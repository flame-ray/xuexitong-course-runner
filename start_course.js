'use strict';

const path = require('node:path');
const { configure, createConsole } = require('./刷课脚本/quiz_api');
const { assist } = require('./刷课脚本/quiz_page');
const { loadApi, saveApi } = require('./刷课脚本/quiz_store');
const { createAutoQuiz } = require('./刷课脚本/auto_quiz');
const { setTimeout: delay } = require('node:timers/promises');
const { listenForStop } = require('./instance');
const { courseKey, selectCourses, createQueue, loadQueue, saveQueue } = require('./course_queue');
const { processCourse } = require('./刷课脚本/course_progress');

const HOME = 'https://i.chaoxing.com/';
const COURSE_LIST = new URL('base', HOME);
const PROFILE = path.join(__dirname, '.runtime', 'edge-profile');
const log = message => console.log('[' + new Date().toLocaleTimeString('zh-CN') + '] ' + message);
class LoginExpiredError extends Error {}
class CourseEntryNotReadyError extends Error {}

function courseIds(url) {
    const params = new Map();
    for (const [name, value] of url.searchParams) {
        const key = name.toLowerCase();
        params.set(key, !params.has(key) || params.get(key) === value ? value : null);
    }
    return { courseId: params.get('courseid'), clazzid: params.get('clazzid'), cpi: params.get('cpi') };
}

function isMooc(url) {
    return url.protocol === 'https:' && /^mooc\d*(?:-ans)?\.chaoxing\.com$/.test(url.hostname);
}

function isStudyUrl(value) {
    const url = new URL(value);
    return isMooc(url) && /^\/(?:mooc\d*-ans\/)?mycourse\/studentstudy\/?$/i.test(url.pathname);
}

function isCourseHome(url) {
    return isMooc(url) && /^\/(?:mooc\d*-ans\/)?mycourse\/(?:stu|studentcourse)\/?$/i.test(url.pathname);
}

function isCourseEntry(url) {
    return isMooc(url) && /^\/(?:mooc\d*-ans\/)?visit\/stucoursemiddle\/?$/i.test(url.pathname);
}

function matchesCourse(value, course) {
    if (!isStudyUrl(value)) return false;
    const ids = courseIds(new URL(value));
    return ids.courseId === course.courseId && ids.clazzid === course.clazzid &&
        (ids.cpi === undefined || ids.cpi === course.cpi);
}

function isLoginUrl(value) {
    const url = new URL(value);
    return url.hostname === 'passport2.chaoxing.com' || (url.hostname.endsWith('.chaoxing.com') && /\/login/i.test(url.pathname));
}

function isCourseList(value) {
    const url = new URL(value);
    return url.origin === COURSE_LIST.origin && /^\/base\/?$/.test(url.pathname);
}

async function poll(fn, timeout, signal) {
    const end = Date.now() + timeout;
    do {
        signal.throwIfAborted();
        const result = await fn();
        if (result) return result;
        await delay(Math.max(0, Math.min(500, end - Date.now())), undefined, { signal });
    } while (Date.now() < end);
    return null;
}

async function connectExistingEdge(chromium, signal) {
    const settings = 'edge://inspect/#remote-debugging';
    log('正在连接已打开的 Edge。如 Edge 弹出调试连接请求，请点「允许」。');
    let prompted = false;
    const browser = await poll(async () => {
        try {
            return await chromium.connectOverCDP('remote-debugging://msedge', {
                noDefaults: true,
                // Existing tabs may be sleeping or waiting on a stalled navigation.
                maxPageAttachTime: 8000,
                timeout: 45000
            });
        } catch (error) {
            signal.throwIfAborted();
            if (!/DevToolsActivePort file not found|invalid DevToolsActivePort file/i.test(error.message)) {
                if (error.name === 'TimeoutError') {
                    throw new Error('等待 Edge 调试连接超时（45 秒）。若已允许，请保持 Edge 打开后重试。', { cause: error });
                }
                if (/Could not connect to msedge/i.test(error.message)) {
                    throw new Error('Edge 的调试端点已就绪，但连接未建立。请在 Edge 确认调试连接请求；若没有请求，请在 ' +
                        settings + ' 取消勾选再重新勾选远程调试，然后重试。', { cause: error });
                }
                throw error;
            }
            if (!prompted) {
                log('正在等待 Edge 启用远程调试（最多 90 秒）。请在已登录的 Edge 打开 ' + settings +
                    '，勾选「Allow remote debugging for this browser instance」。勾选后会自动继续。');
                prompted = true;
            }
            return null;
        }
    }, 90000, signal);
    if (!browser) throw new Error('等待超时，Edge 尚未生成调试端点。请确认在已登录的 Edge 窗口中勾选了远程调试。');
    return browser;
}

async function waitLogin(home, context, signal, existingEdge) {
    await home.goto(existingEdge ? COURSE_LIST.href : HOME, {
        waitUntil: existingEdge ? 'commit' : 'domcontentloaded', timeout: 30000
    });
    const isReady = page => {
        if (existingEdge) return isCourseList(page.url());
        const url = new URL(page.url());
        return url.origin === HOME.slice(0, -1) && !isLoginUrl(page.url());
    };
    if (existingEdge && isReady(home)) return;
    log(existingEdge ? '当前会话需要登录，请在脚本打开的学习通标签页扫码。' : '如页面要求登录，请在专用 Edge 窗口扫码。');
    const ready = await poll(() => (existingEdge ? [home] : context.pages()).some(isReady), 10 * 60 * 1000, signal);
    if (!ready) throw new Error('等待登录超时');
}

async function discoverCourses(page, signal, existingEdge) {
    if (!existingEdge) await page.goto(COURSE_LIST.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (isLoginUrl(page.url())) return [];
    if (existingEdge && !isCourseList(page.url())) return [];
    const links = await poll(async () => {
        const courses = await Promise.all(page.frames().map(frame => frame.evaluate(() =>
            Array.from(document.querySelectorAll('a.color1[href*=stucoursemiddle]'), link => {
                const title = link.closest('.course')?.querySelector('.course-name');
                return { name: (title?.title || title?.innerText || '').trim(), href: link.href };
            })
        ).catch(() => [])));
        const found = courses.flat();
        return found.length ? found : null;
    }, 15000, signal);
    const unique = new Map();
    for (const link of links || []) {
        const url = new URL(link.href);
        if (!isCourseEntry(url) && !isCourseHome(url)) continue;
        const ids = courseIds(url);
        if (!link.name || ![ids.courseId, ids.clazzid, ids.cpi].every(id => /^\d+$/.test(id || ''))) continue;
        unique.set(courseKey(ids), { ...ids, name: link.name, href: url.href });
    }
    return [...unique.values()];
}

function matchingCourses(courses, input) {
    const exact = courses.filter(course => course.name === input);
    return exact.length ? exact : courses.filter(course => course.name.includes(input));
}

function listCourses(courses) {
    courses.forEach((course, i) => {
        log('  ' + (i + 1) + '. ' + course.name + '（课程 ' + course.courseId + '，班级 ' + course.clazzid + '）');
    });
}

async function enterCourse(landing, opened, course, signal) {
    const url = new URL(course.href);
    if (!isCourseEntry(url) && !isCourseHome(url)) throw new Error('课程列表里的入口地址无法识别');
    await landing.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 40000 });
    if (isLoginUrl(landing.url())) throw new LoginExpiredError('学习通登录已过期');
    if (matchesCourse(landing.url(), course)) return landing;
    const landingUrl = new URL(landing.url());
    if (isStudyUrl(landing.url())) throw new Error('学习页的课程或班级与选择不一致，已中止');
    if (!isCourseHome(landingUrl)) throw new Error('未进入课程主页（' + landingUrl.hostname + landingUrl.pathname + '）');
    await landing.locator('a[title="章节"]').first().click({ timeout: 7000 }).catch(error => {
        if (error.name !== 'TimeoutError') throw error;
    });
    const activated = await poll(async () => {
        if ([...opened].some(page => !page.isClosed() && matchesCourse(page.url(), course))) return true;
        for (const frame of landing.frames()) {
            const initiated = await frame.evaluate(({ courseId, clazzid }) => {
                if (typeof window.toOld !== 'function') return false;
                for (const item of document.querySelectorAll(".chapter_item[onclick*='toOld']")) {
                    const match = (item.getAttribute('onclick') || '').match(/toOld\(\s*['"](\d+)['"]\s*,\s*['"](\d+)['"]\s*,\s*['"](\d+)['"]/);
                    if (match && match[1] === courseId && match[3] === clazzid) {
                        window.toOld(courseId, match[2], clazzid, 0);
                        return true;
                    }
                }
                return false;
            }, course).catch(error => {
                if (/Execution context was destroyed|Frame was detached|Cannot find context/i.test(error.message)) return false;
                throw error;
            });
            if (initiated) return true;
        }
        return false;
    }, 30000, signal);
    if (!activated) throw new CourseEntryNotReadyError('未能加载属于所选课程和班级的章节入口');

    const study = await poll(() => [...opened].find(page => !page.isClosed() && matchesCourse(page.url(), course)), 25000, signal);
    if (!study) {
        if ([...opened].some(page => isLoginUrl(page.url()))) throw new LoginExpiredError('学习通登录已过期');
        if ([...opened].some(page => isStudyUrl(page.url()))) throw new Error('学习页的课程或班级与选择不一致，已中止');
        throw new CourseEntryNotReadyError('未打开所选课程的学习页');
    }
    return study;
}

function parseSeekPosition(text) {
    if (/^\d+(?:\.\d+)?%$/.test(text)) {
        const percent = Number(text.slice(0, -1));
        return percent <= 100 ? { percent } : null;
    }
    const time = text.match(/^(\d+):([0-5]\d)$/);
    const seconds = time ? Number(time[1]) * 60 + Number(time[2]) :
        /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
    return Number.isFinite(seconds) ? { seconds } : null;
}

const temporaryNetworkError = error =>
    /\bnet::ERR_(?:INTERNET_DISCONNECTED|NETWORK_CHANGED|CONNECTION_(?:RESET|CLOSED|TIMED_OUT|REFUSED)|TIMED_OUT|NAME_NOT_RESOLVED)\b/i.test(error.message);

function reviewNote(item) {
    const count = item.remaining > 0 ? '（目录显示剩余 ' + item.remaining + ' 个任务）' : '';
    return item.title + count + '｜' + item.reasons.join('、');
}

async function monitorCourse(page, course, signal, registerSeek, answerQuiz) {
    let prior = '';
    const reported = new Map();
    return processCourse(page, {
        signal,
        registerSeek,
        answerQuiz,
        guard() {
            if (isLoginUrl(page.url())) throw new LoginExpiredError('学习通登录已过期');
            if (!matchesCourse(page.url(), course)) throw new Error('学习页已离开所选课程或班级');
        },
        onCatalog(rows) {
            const completed = rows.filter(row => row.state === 'complete').length;
            const knownPending = rows.filter(row => row.state === 'pending');
            const count = knownPending.reduce((total, row) => total + (row.remaining ?? 0), 0);
            const summary = '确认完成 ' + completed + '/' + rows.length + ' 节，目录显示 ' + knownPending.length + ' 节有待做任务' +
                (count ? '（在显示数字的小节中合计 ' + count + ' 个）' : '');
            if (summary !== prior) log('《' + course.name + '》' + summary);
            prior = summary;
        },
        onSection(row) {
            if (row.state === 'unknown') log('目录未标明任务状态，核对小节《' + row.title + '》的任务卡片');
            else log('正在核对《' + row.title + '》的任务卡片。');
        },
        onReview(row, reasons) {
            const status = reasons.includes('需要答题') ? '已跳过答题，记录为待复核。' : '已记录为待复核。';
            log('《' + row.title + '》' + status + reasons.join('、'));
        },
        onTasks(row, tab, tasks) {
            if (!tasks.length) return;
            const counts = ['complete', 'pending', 'unknown'].map(state => tasks.filter(task => task.state === state).length);
            const key = row.index + ':' + tab.index;
            const summary = '已完成 ' + counts[0] + '、待处理 ' + counts[1] + '、状态未确认 ' + counts[2];
            if (reported.get(key) !== summary) {
                log(row.title + (tab.title ? ' / ' + tab.title : '') + '（' + summary + '）');
                reported.set(key, summary);
            }
        },
        onPlayback(row, tab, task, event, value) {
            const location = row.title + (tab.title ? ' / ' + tab.title : '');
            const video = '任务点 ' + (task.index + 1);
            const messages = {
                started: '已核实「任务点未完成」，等待播放时间推进',
                retry: '播放器仍暂停，重试一次播放',
                advanced: '播放时间已推进',
                rate: '当前实际倍速 ' + value + '×',
                seekEnd: value,
                deferred: value + '，已列为待复核，继续处理其他任务。',
                document: task.inferredDocument ? '目录剩 1 个任务，本节定位到唯一待核对的课件，开始滚动查看器。' :
                    '找到未完成的课件，开始滚动查看器。',
                documentProgress: '课件当前页 ' + value,
                documentEnd: '课件已滚到当前底部，等待学习通确认。'
            };
            log(location + '｜' + video + '｜' + messages[event]);
        }
    });
}

async function main() {
    if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('需要 Node.js 20 或更高版本');
    const { chromium } = require('playwright-core');
    const args = process.argv.slice(2);
    const existingEdge = args[0] === '--existing-edge';
    if (existingEdge) args.shift();
    const controller = new AbortController();
    const { signal } = controller;
    const ownedTabs = new Set();
    let attachedBrowser;
    let context;
    let launching;
    let home;
    let readline;
    let api;
    let closing;
    const stop = () => {
        if (closing) return closing;
        controller.abort();
        readline?.close();
        closing = (async () => {
            if (launching) await launching.catch(() => {});
            if (existingEdge) {
                const browser = attachedBrowser;
                await Promise.allSettled([...ownedTabs].map(tab => tab.close()));
                await browser?.close();
            } else if (context) {
                await context.close();
            }
        })();
        return closing;
    };
    let server;
    try {
        server = await listenForStop(stop);
    } catch (error) {
        if (error.code === 'EADDRINUSE' || error.code === 'EACCES') {
            throw new Error('无法启动当前目录的实例。若已经打开，请使用原窗口或先运行 stop.cmd。');
        }
        throw error;
    }
    const onSignal = () => { stop().catch(() => {}); };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    function ownTab(tab) {
        if (existingEdge) {
            ownedTabs.add(tab);
            tab.once('close', () => ownedTabs.delete(tab));
        }
        return tab;
    }

    async function openTab() {
        const tab = ownTab(await context.newPage());
        if (signal.aborted) {
            await tab.close().catch(() => {});
            signal.throwIfAborted();
        }
        return tab;
    }

    async function openCourseList() {
        if (existingEdge) {
            const current = context.pages().find(tab => isCourseList(tab.url()));
            if (current) {
                log('已找到已打开的学习通课程列表。');
                return current;
            }
            log('正在当前 Edge 中打开学习通课程列表。');
        }
        const tab = (!existingEdge && context.pages()[0]) || await openTab();
        await waitLogin(tab, context, signal, existingEdge);
        return tab;
    }

    async function openBrowser() {
        signal.throwIfAborted();
        const opening = existingEdge ? connectExistingEdge(chromium, signal).then(browser => {
            attachedBrowser = browser;
            browser.once('disconnected', () => {
                if (attachedBrowser === browser) {
                    attachedBrowser = null;
                    context = null;
                }
            });
            const opened = browser.contexts()[0];
            if (!opened) throw new Error('已连接 Edge，但未找到可用的浏览器会话。');
            return opened;
        }) : chromium.launchPersistentContext(PROFILE, {
            channel: 'msedge', headless: false, viewport: null,
            handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
            args: ['--start-maximized']
        }).catch(error => {
            if (/distribution.*msedge.*not found|executable doesn.t exist/i.test(error.message)) {
                throw new Error('找不到本机 Microsoft Edge，请安装 Edge 后再启动。');
            }
            throw error;
        });
        launching = opening.then(opened => {
            context = opened;
            opened.on('close', () => { if (context === opened) context = null; });
            return opened;
        });
        await launching;
        signal.throwIfAborted();
        if (existingEdge) log('已连接当前 Edge 会话。');
        home = await openCourseList();
    }

    async function runSelected(course, registerSeek, batch) {
        const answerQuiz = createAutoQuiz(api, log);
        for (let attempt = 1; attempt <= 3; attempt++) {
            signal.throwIfAborted();
            const opened = new Set();
            let holdForReview = null;
            try {
                if (!context) await openBrowser();
                const landing = await openTab();
                opened.add(landing);
                landing.on('popup', popup => opened.add(ownTab(popup)));
                const study = await enterCourse(landing, opened, course, signal);
                log('已核对课程及班级，开始处理《' + course.name + '》。');
                const result = await monitorCourse(study, course, signal, registerSeek, answerQuiz);
                if (result.status === 'incomplete' && !batch) {
                    if (matchesCourse(study.url(), course)) holdForReview = study;
                }
                return result;
            } catch (error) {
                signal.throwIfAborted();
                if (attempt === 3) throw error;
                if (context && error instanceof LoginExpiredError) {
                    log('登录已过期，重新登录后继续同一门课程。');
                    if (home.isClosed() || (existingEdge && !ownedTabs.has(home))) home = await openTab();
                    await waitLogin(home, context, signal, existingEdge);
                } else if (!context) {
                    log(existingEdge ? 'Edge 连接已断开，正在重新连接。' : '专用浏览器已退出，重新打开并进入同一门课程。');
                } else if (error instanceof CourseEntryNotReadyError) {
                    log(error.message + '，重试进入同一门课程。');
                } else if (temporaryNetworkError(error)) {
                    log('网络连接中断，正在等待后重试《' + course.name + '》（第 ' + (attempt + 1) + '/3 次）。');
                    await delay(attempt * 1500, undefined, { signal });
                } else {
                    throw error;
                }
            } finally {
                await Promise.allSettled([...opened].filter(page => page !== holdForReview).map(page => page.close()));
            }
        }
    }

    async function runAndReport(course, allowSeek = false, batch = false) {
        let seekVideo;
        let seeking = false;
        const registerSeek = allowSeek ? action => { seekVideo = action; } : undefined;
        const handleLine = async line => {
            const match = line.trim().match(/^seek(?:\s+(.*))?$/i);
            if (!match) return;
            if (!allowSeek) return log('本次选择正常播放，未启用进度条拖动。');
            const target = parseSeekPosition((match[1] || '').trim());
            if (!target) return log('用法：seek 80、seek 1:20 或 seek 50%。');
            if (seeking) return log('上一条进度命令仍在执行。');
            if (!seekVideo) return log('当前还没有正在播放的未完成视频。');
            seeking = true;
            try {
                log(await seekVideo(target));
            } catch (error) {
                if (!signal.aborted) log('进度条操作未成功：' + error.message.split('\n')[0]);
            } finally {
                seeking = false;
            }
        };
        readline?.on('line', handleLine);
        let result;
        try {
            result = await runSelected(course, registerSeek, batch);
        } finally {
            readline?.off('line', handleLine);
        }
        if (result.status === 'complete') {
            log('《' + course.name + '》的目录已确认全部完成。');
            return result;
        }
        log('《' + course.name + '》还有 ' + result.pending.length + ' 节未确认完成。');
        if (result.haltedAt) log('已暂停处理《' + result.haltedAt + '》，等待核对。');
        for (const item of result.details) log('  ' + reviewNote(item));
        return result;
    }

    async function getCourses() {
        if (!context) await openBrowser();
        if (existingEdge && (home.isClosed() || (!ownedTabs.has(home) && !isCourseList(home.url())))) {
            home = await openCourseList();
        } else if (home.isClosed()) {
            home = await openTab();
        }
        let courses = await discoverCourses(home, signal, existingEdge);
        if (!courses.length && isLoginUrl(home.url())) {
            if (existingEdge && !ownedTabs.has(home)) home = await openTab();
            await waitLogin(home, context, signal, existingEdge);
            courses = await discoverCourses(home, signal, existingEdge);
        }
        return courses;
    }

    async function askPlaybackMode() {
        const mode = (await readline.question('进度条模式：1 正常播放（默认），2 自动拖到最右端：', { signal })).trim();
        if (mode && mode !== '1' && mode !== '2') {
            log('请输入 1 或 2，可重新选择课程。');
            return null;
        }
        if (mode === '2') log('视频开始播放后会自动尝试拖到最右端，锁定进度条的视频继续正常播放。');
        return mode === '2';
    }

    function showQueue(queue, available, showNotes) {
        const labels = { waiting: '待运行', complete: '已确认完成', review: '待核对', error: '失败，可重试' };
        const matched = queue.items.filter(item => available.has(item.id));
        for (const item of matched) {
            const course = available.get(item.id);
            log('  《' + course.name + '》（班级 ' + course.clazzid + '） ' + labels[item.status]);
            if (showNotes) for (const note of item.notes || []) log('    ' + note);
        }
        const counts = Object.keys(labels).map(status => labels[status] + ' ' + matched.filter(item => item.status === status).length);
        const missing = queue.items.length - matched.length;
        log('队列汇总 ' + counts.join('，') + (missing ? '，当前列表找不到 ' + missing + ' 门' : ''));
    }

    async function runQueue(queue, available) {
        const pending = queue.items.filter(item => item.status !== 'complete' && available.has(item.id));
        const ordered = [...pending.filter(item => item.status === 'waiting'), ...pending.filter(item => item.status !== 'waiting')];
        for (const [index, item] of ordered.entries()) {
            signal.throwIfAborted();
            const course = available.get(item.id);
            log('队列 ' + (index + 1) + '/' + ordered.length + '  《' + course.name + '》（班级 ' + course.clazzid + '）');
            try {
                const result = await runAndReport(course, queue.allowSeek, true);
                item.status = result.status === 'complete' ? 'complete' : 'review';
                item.notes = result.status === 'complete' ? undefined :
                    ['还有 ' + result.pending.length + ' 节未确认完成。', ...result.details.map(reviewNote)];
            } catch (error) {
                signal.throwIfAborted();
                item.status = 'error';
                item.notes = [temporaryNetworkError(error) ? '网络连接失败，恢复后可续跑。' : '本次处理失败，请查阅终端错误。'];
                log('《' + course.name + '》处理失败：' + error.message.split('\n')[0]);
            }
            await saveQueue(queue);
        }
        showQueue(queue, available, false);
    }

    try {
        api = await loadApi().catch(() => {
            log('无法读取加密配置，已关闭自动答题。可输入 api 重新配置。');
            return null;
        });
        log('v' + require('./package.json').version + (api
            ? '  已启用自动答题和提交。' + new URL(api.url).origin + '  ' + api.model + '，可能产生费用。'
            : '  未配置密钥，自动跳过答题。'));
        await openBrowser();
        if (args.length) {
            const candidates = matchingCourses(await getCourses(), args.join(' ').trim());
            if (candidates.length !== 1) {
                listCourses(candidates);
                throw new Error(candidates.length ? '课程名称匹配到多门课程，请使用交互模式选择班级' : '未找到所选课程');
            }
            if ((await runAndReport(candidates[0])).status !== 'complete') {
                process.exitCode = 2;
                log(existingEdge ? '已保留学习通标签页供核对，可运行 stop.cmd 退出。' :
                    '已保留专用 Edge 供核对，可关闭浏览器或运行 stop.cmd 退出。');
                const reviewContext = context;
                if (reviewContext && !signal.aborted) {
                    await new Promise(resolve => {
                        const finish = () => {
                            reviewContext.off('close', finish);
                            signal.removeEventListener('abort', finish);
                            resolve();
                        };
                        reviewContext.once('close', finish);
                        signal.addEventListener('abort', finish, { once: true });
                    });
                }
            }
            return;
        }
        const terminal = createConsole(process.stdin, process.stdout);
        readline = terminal.readline;
        readline.on('SIGINT', onSignal);
        const ask = async prompt => (await readline.question(prompt, { signal })).trim();
        for (;;) {
            const input = await ask('\n输入课程名，或输入 list 查看课程、batch 批量、resume 续跑、report 汇总、api 配置、ai 答题、exit 退出：');
            if (!input) continue;
            const command = input.toLowerCase();
            if (command === 'exit') return;
            try {
                if (command === 'api') {
                    const next = await configure(api, ask, terminal.readKey, log, signal);
                    if (next === api && api) continue;
                    await saveApi(next);
                    api = next;
                    log(api ? '已加密保存，跑课时自动答题并提交。' : '已清除配置，自动跳过答题。');
                    continue;
                }
                if (command === 'ai') {
                    if (!context) await openBrowser();
                    await assist(context, api, ask, log, signal);
                    continue;
                }
                const courses = await getCourses();
                if (!courses.length) {
                    log('暂未获取课程列表，请在浏览器确认登录后重试。');
                    continue;
                }
                if (command === 'list') {
                    listCourses(courses);
                    continue;
                }
                if (command === 'batch' || command === 'resume' || command === 'report') {
                    const available = new Map(courses.map(course => [courseKey(course), course]));
                    if (command === 'batch') {
                        listCourses(courses);
                        const selection = (await readline.question('选课序号（如 1,3-5，或 all 全部；回车取消）：', { signal })).trim();
                        if (!selection) continue;
                        const selected = selectCourses(selection, courses);
                        log('本次将按以下顺序处理。');
                        listCourses(selected);
                        const allowSeek = await askPlaybackMode();
                        if (allowSeek === null) continue;
                        const queue = createQueue(selected, allowSeek);
                        await saveQueue(queue);
                        await runQueue(queue, available);
                    } else {
                        const queue = await loadQueue();
                        if (!queue) log('还没有保存的队列，可以输入 batch 创建。');
                        else if (command === 'report') showQueue(queue, available, true);
                        else await runQueue(queue, available);
                    }
                    continue;
                }
                const candidates = matchingCourses(courses, input);
                let course = candidates[0];
                if (candidates.length > 1) {
                    listCourses(candidates);
                    const inputNumber = (await readline.question('输入课程序号：', { signal })).trim();
                    course = /^\d+$/.test(inputNumber) ? candidates[Number(inputNumber) - 1] : null;
                }
                if (!course) {
                    log(candidates.length ? '序号无效，请重新选择。' : '未找到课程，可输入 list 查看。');
                    continue;
                }
                const allowSeek = await askPlaybackMode();
                if (allowSeek !== null) await runAndReport(course, allowSeek);
            } catch (error) {
                signal.throwIfAborted();
                log('处理未完成：' + error.message);
            }
        }
    } catch (error) {
        if (!signal.aborted) throw error;
    } finally {
        try { await stop(); }
        finally {
            server.close();
            process.off('SIGINT', onSignal);
            process.off('SIGTERM', onSignal);
        }
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error('程序退出：' + error.message);
        process.exitCode = 1;
    });
}

module.exports = { matchesCourse, matchingCourses, enterCourse, monitorCourse };
