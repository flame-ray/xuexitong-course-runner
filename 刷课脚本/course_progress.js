'use strict';

const { setTimeout: delay } = require('node:timers/promises');

const rowsSelector = '#coursetree .posCatalog_select';
const tabsSelector = '.prev_title, .prev_white, [id^="dct"]';
const sampleInterval = 1500;
const settleTime = 6000;
const unconfirmedVideo = '视频已结束，平台尚未确认任务完成';
const unconfirmedDocument = '课件已滚到底，平台尚未确认任务完成';
const questionRequired = '需要答题';
class StudyContextChangedError extends Error {}

function describeCatalog(rows) {
    return rows.flatMap((node, index) => {
        if (node.matches('.firstLayer') || node.querySelector('.posCatalog_select')) return [];
        const own = selector => [...node.querySelectorAll(selector)].filter(el => el.closest('.posCatalog_select') === node);
        const title = own('.posCatalog_name')[0];
        if (!title) return [];
        const listItem = node.closest('li');
        const scope = listItem?.querySelectorAll('.posCatalog_select').length === 1 ? listItem : node;
        const complete = own('.icon_Completed, .icon_yiwanc').length > 0 || node.matches('.icon_Completed');
        const ariaCount = Array.from(scope.querySelectorAll('[title], [aria-label]'))
            .map(el => [el.title, el.getAttribute('aria-label')])
            .flat().map(text => text?.trim().match(/^(\d+)\s*个待完成任务点$/)?.[1]).find(Boolean);
        const knownCount = own('.catalog_points_yi, .jobUnfinishCount, .icon_NotComplete')
            .map(el => el.textContent.trim()).find(text => /^\d+$/.test(text));
        const numericBadge = !complete && Array.from(scope.querySelectorAll('span, em, i, b'))
            .find(el => !el.children.length && !el.closest('.posCatalog_name') &&
                /^\d+$/.test(el.textContent.trim()));
        const counterText = ariaCount ?? knownCount ?? (numericBadge ? numericBadge.textContent.trim() : undefined);
        const remaining = counterText === undefined ? null : Number(counterText);
        const incomplete = remaining > 0 || (remaining === null && own('.icon_NotComplete').length > 0);
        const chapterId = node.getAttribute('data-knowledgeid') ||
            node.id.match(/^cur(\d+)$/)?.[1] || node.parentElement?.id.match(/^cur(\d+)$/)?.[1];
        return [{
            index, title: title.getAttribute('title') || title.textContent.trim() || ('第 ' + (index + 1) + ' 节'),
            active: node.matches('.posCatalog_active'), remaining, chapterId,
            state: incomplete ? 'pending' : complete ? 'complete' : 'unknown'
        }];
    });
}

function describeTabs(tabs) {
    const isVisible = el => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const dctId = /^dct(\d+)$/;
    const hasVideoPageTabs = tabs.some(element => dctId.test(element.id) && isVisible(element));
    const cardsFrame = Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]')).find(isVisible);
    const num = cardsFrame ? new URL(cardsFrame.src).searchParams.get('num') : null;
    return tabs.flatMap((element, index) => {
        if (!isVisible(element)) return [];
        const id = element.id.match(dctId)?.[1];
        if (hasVideoPageTabs ? !id : element.parentElement?.closest('.prev_title, .prev_white')) return [];
        const title = (element.getAttribute('title') || element.textContent).trim();
        const active = id ? (num === null ? element.matches('.active,[aria-selected="true"]') : Number(id) === Number(num) + 1)
            : element.matches('.prev_title');
        return [{ index, id: id ? element.id : null, title, active }];
    });
}

function readFrame() {
    const visible = el => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length) &&
        getComputedStyle(el).visibility !== 'hidden';
    const iframes = Array.from(document.querySelectorAll('iframe'));
    const videos = Array.from(document.querySelectorAll('video'));
    const playerFrame = frame => frame.matches('.ans-insertvideo-online') ||
        [frame.getAttribute('src'), frame.getAttribute('data-src')].some(src => /\/(?:ananas\/modules\/)?video(?:\/|[?.])/i.test(src || ''));
    const documentFrame = frame => [frame.getAttribute('src'), frame.getAttribute('data-src')].some(
        src => /\/ananas\/modules\/(?:zt\/)?(?:ppt|pdf|doc|document)\/index\.html(?:[?#]|$)/i.test(src || ''));
    const completionLabels = new Set(['任务点未完成', '任务点已完成']);
    const badges = Array.from(document.querySelectorAll('.ans-job-icon,[aria-label],[title],[aria-labelledby]')).flatMap(node => {
        const referenced = (node.getAttribute('aria-labelledby') || '').trim().split(/\s+/)
            .map(id => document.getElementById(id)?.textContent || '').join(' ');
        const labels = [node.getAttribute('aria-label'), node.title, node.textContent, referenced]
            .map(label => (label || '').replace(/\s/g, '')).filter(label => completionLabels.has(label));
        return labels.length || node.matches('.ans-job-icon') ? [{ node, labels }] : [];
    });
    const cards = new Map();
    for (const [index, badge] of badges.entries()) {
        let card = badge.node.closest('.ans-attach-ct, .videoContainer');
        if (!card) {
            for (let parent = badge.node.parentElement, depth = 0; parent && parent !== document.body && depth < 3;
                parent = parent.parentElement, depth++) {
                const peers = badges.filter(other => parent.contains(other.node) &&
                    !other.node.contains(badge.node) && !badge.node.contains(other.node));
                if (peers.length) break;
                const media = [...parent.querySelectorAll('iframe')].filter(frame => playerFrame(frame) || documentFrame(frame)).length +
                    parent.querySelectorAll('video').length;
                if (media === 1) { card = parent; break; }
            }
        }
        card ||= badge.node.closest('.ans-job') || badge.node;
        const recorded = cards.get(card) || { index, labels: new Set() };
        badge.labels.forEach(label => recorded.labels.add(label));
        cards.set(card, recorded);
    }
    const tasks = Array.from(cards).flatMap(([card, { index, labels }]) => {
        const playerFrames = Array.from(card.querySelectorAll('iframe')).filter(frame => visible(frame) && playerFrame(frame));
        const documentFrames = Array.from(card.querySelectorAll('iframe')).filter(frame => visible(frame) && documentFrame(frame));
        const direct = Array.from(card.querySelectorAll('video')).filter(visible);
        if (!visible(card) && !playerFrames.length && !direct.length && !documentFrames.length) return [];
        const state = labels.size !== 1 ? 'unknown' : labels.has('任务点未完成') ? 'pending' : 'complete';
        return [{
            index, state, unlabeledTask: labels.size === 0,
            iframeIndex: playerFrames.length === 1 && !direct.length && !documentFrames.length ? iframes.indexOf(playerFrames[0]) : -1,
            videoIndex: direct.length === 1 && !playerFrames.length && !documentFrames.length ? videos.indexOf(direct[0]) : -1,
            documentIndex: documentFrames.length === 1 && !playerFrames.length && !direct.length ? iframes.indexOf(documentFrames[0]) : -1
        }];
    });
    const region = document.querySelector('#pageDiv');
    if (region && /^\/(?:mooc\d*-ans\/)?knowledge\/cards\/?$/i.test(location.pathname)) {
        const viewers = iframes.filter(frame => region.contains(frame) && visible(frame) && documentFrame(frame));
        if (viewers.length === 1) {
            const [viewer] = viewers;
            const documentIndex = iframes.indexOf(viewer);
            if (!tasks.some(task => task.documentIndex === documentIndex)) {
                const unbound = tasks.filter(task => task.unlabeledTask &&
                    task.iframeIndex < 0 && task.videoIndex < 0 && task.documentIndex < 0);
                const marker = unbound.length === 1 ? badges[unbound[0].index]?.node : null;
                if (marker && region.contains(marker) &&
                    (marker.compareDocumentPosition(viewer) & Node.DOCUMENT_POSITION_FOLLOWING) &&
                    tasks.every(task => task === unbound[0] || task.state === 'complete')) {
                    unbound[0].documentIndex = documentIndex;
                } else if (!tasks.length) {
                    tasks.push({ index: badges.length, state: 'unknown', unmarkedDocument: true,
                        iframeIndex: -1, videoIndex: -1, documentIndex });
                }
            }
        }
    }
    // An inline worksheet can share the page with unrelated videos. Only a player
    // prompt or a modal should interrupt media playback.
    const blockingQuiz = Array.from(document.querySelectorAll('.ans-videoquiz, .ans-video-quiz, .video-quiz, #videoquiz-submit,' +
        ' :is([aria-modal=true],dialog[open],.video-js) :is(.chapter-test,.TiMu,.questionLi)')).some(visible);
    const inlineQuiz = Array.from(document.querySelectorAll('.chapter-test, .TiMu .Zy_TItle, .questionLi .mark_name')).some(visible) ||
        (Array.from(document.querySelectorAll('input[type="radio"], input[type="checkbox"]')).filter(el => visible(el) || visible(el.closest('label') || el)).length >= 2 &&
            Array.from(document.querySelectorAll('button, a, input[type="submit"]')).some(el => visible(el) &&
                /^(提交答案|提交并继续|提交|交卷)$/.test((el.value || el.textContent).trim())));
    return { tasks, blockingQuiz, inlineQuiz };
}

async function activeFrames(top, chapterId) {
    const frames = [top];
    for (const frame of frames) {
        for (const child of frame.childFrames()) {
            const url = new URL(child.url() || 'about:blank');
            if (url.protocol !== 'about:' && (url.protocol !== 'https:' || !url.hostname.endsWith('.chaoxing.com'))) continue;
            const knowledge = [...url.searchParams].find(([key]) => key.toLowerCase() === 'knowledgeid')?.[1];
            if (chapterId && knowledge && knowledge !== chapterId) continue;
            const element = await child.frameElement().catch(() => null);
            if (!element) continue;
            try {
                if (await element.isVisible().catch(() => false)) frames.push(child);
            } finally {
                await element.dispose();
            }
        }
    }
    return frames;
}

async function capture(page, chapterId) {
    const frames = await activeFrames(page.mainFrame(), chapterId);
    const results = await Promise.all(frames.map(frame => frame.evaluate(readFrame).catch(() => null)));
    return {
        blockingQuiz: results.some(result => result?.blockingQuiz),
        inlineQuiz: results.some(result => result?.inlineQuiz),
        tasks: results.flatMap((result, i) => (result?.tasks || []).map(task => ({
            ...task, frame: frames[i], key: i + ':' + task.index, frameUrl: frames[i].url()
        })))
    };
}

async function cardFrame(task, index) {
    if (index < 0) return null;
    const element = await task.frame.locator('iframe').nth(index).elementHandle({ timeout: 1000 }).catch(() => null);
    if (!element) return null;
    try {
        const frame = await element.contentFrame();
        return frame && /^https:\/\/[^/]+\.chaoxing\.com\//i.test(frame.url()) ? frame : null;
    } finally {
        await element.dispose();
    }
}

async function locateVideo(task) {
    if (task.videoIndex >= 0) return task.frame.locator('video').nth(task.videoIndex);
    const frame = await cardFrame(task, task.iframeIndex);
    return frame && await frame.locator('video').count() === 1 ? frame.locator('video') : null;
}

async function locateDocument(task) {
    const frame = await cardFrame(task, task.documentIndex);
    const path = frame && new URL(frame.url()).pathname;
    return path && /^\/ananas\/modules\/(?:zt\/)?(?:ppt|pdf|doc|document)\/index\.html$/i.test(path) ? frame : null;
}

async function readVideo(video) {
    return video?.evaluate(el => ({
        ready: el.readyState >= 1 && Number.isFinite(el.duration) && el.duration > 0 && !el.error,
        ended: el.ended, paused: el.paused, time: el.currentTime,
        source: el.currentSrc, rate: el.playbackRate, duration: el.duration,
        readyState: el.readyState, seeking: el.seeking, errorCode: el.error?.code
    }), undefined, { timeout: 1200 }).catch(() => null);
}

async function prepareVideo(video) {
    await video?.evaluate(el => {
        // Let the browser load metadata without starting playback or seeking.
        if (el.paused && el.readyState === 0 && el.preload === 'none') el.preload = 'metadata';
    }, undefined, { timeout: 1200 }).catch(() => {});
}

async function waitForTasks(readTasks, processed, signal, guard, videoTab, materialTab, quizTab) {
    let signature;
    let settledSince;
    let lastObserved = [];
    let inlineQuiz = false;
    let revealed;
    const deadline = Date.now() + (videoTab ? 60000 : materialTab ? 12000 : 25000);
    while (Date.now() < deadline) {
        signal.throwIfAborted();
        await guard();
        const snapshot = await readTasks();
        if (snapshot.blockingQuiz || snapshot.sectionComplete) return snapshot;
        inlineQuiz = snapshot.inlineQuiz || quizTab;
        const observed = await Promise.all(snapshot.tasks.map(async task => {
            if (task.state !== 'pending') return task;
            if (task.documentIndex >= 0) return { ...task, documentReady: Boolean(await locateDocument(task)) };
            const video = await locateVideo(task);
            await prepareVideo(video);
            return { ...task, media: await readVideo(video) };
        }));
        const nextSignature = JSON.stringify(observed.map(task => [task.frameUrl, task.key, task.state,
            task.media?.ready, task.media?.source, task.documentReady]));
        if (nextSignature !== signature) {
            signature = nextSignature;
            settledSince = Date.now();
        }
        lastObserved = observed;
        if ((observed.length || inlineQuiz) && Date.now() - settledSince >= settleTime) {
            const untried = observed.filter(task => task.state === 'pending' && !processed.has(task.key));
            const loading = untried.filter(task => !task.media?.errorCode);
            if (untried.some(task => task.media?.ready || task.documentReady) ||
                !loading.some(task => task.iframeIndex >= 0 || task.videoIndex >= 0 || task.documentIndex >= 0)) return { tasks: observed, inlineQuiz };
            const lazy = loading.find(task => task.iframeIndex >= 0 || task.documentIndex >= 0);
            if (lazy && lazy.key !== revealed) {
                await guard();
                revealed = lazy.key;
                const index = lazy.documentIndex >= 0 ? lazy.documentIndex : lazy.iframeIndex;
                await lazy.frame.locator('iframe').nth(index).scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {});
            }
        }
        await delay(sampleInterval, undefined, { signal });
    }
    return { inlineQuiz, tasks: lastObserved.map(task => ({
        ...task, media: task.media ? { ...task.media, ready: false } : null, documentReady: false
    })) };
}

async function selectHighestPlaybackRate(player, video, media, signal) {
    try {
        const control = player.locator('.vjs-playback-rate').first();
        if (!(await control.count())) return;
        if (!(await control.isVisible())) await player.hover({ timeout: 1500 });
        if (!(await control.isVisible()) || !(await control.isEnabled())) return;
        const items = control.locator('.vjs-menu-item:visible');
        if (!(await items.count())) await control.hover({ timeout: 1500 });
        if (!(await items.count())) {
            const button = control.locator('button[aria-haspopup], .vjs-menu-button').first();
            await (await button.count() ? button : control).click({ timeout: 1500 });
            await items.first().waitFor({ state: 'visible', timeout: 1200 });
        }
        const highest = await items.evaluateAll(elements => elements.reduce((best, element, index) => {
            if (element.closest('[aria-disabled="true"],[disabled],.vjs-disabled')) return best;
            const text = element.querySelector('.vjs-menu-item-text')?.textContent || element.textContent || '';
            const shown = text.normalize('NFKC').trim().match(/^(\d+(?:\.\d+)?)\s*(?:[x×]|倍(?:速)?)$/i)?.[1];
            const rate = Number(element.getAttribute('data-playback-rate') || shown);
            return Number.isFinite(rate) && rate > (best?.rate ?? 0) ? { index, rate } : best;
        }, null));
        if (!highest || Math.abs(highest.rate - media.rate) < 0.001) return;
        signal.throwIfAborted();
        const latest = await readVideo(video);
        if (!latest || latest.source !== media.source || latest.ended || latest.paused) return;
        await items.nth(highest.index).click({ timeout: 1500 });
        await delay(450, undefined, { signal });
    } catch {
        signal.throwIfAborted();
    }
}

async function seekWithPlayer(page, player, video, source, target, signal, canSeek) {
    if (!(await canSeek())) return '当前任务不可拖动。';
    const media = await readVideo(video);
    if (!media?.ready || media.source !== source || media.ended) return '当前视频已切换或无法拖动。';
    const destination = target.percent === undefined ? target.seconds : target.percent * media.duration / 100;
    if (!Number.isFinite(destination) || destination < 0 || destination > media.duration) return '位置超出当前视频时长。';
    const toEnd = target.percent === 100;
    const bar = player.locator('.vjs-progress-holder[role="slider"]').first();
    if (!(await bar.count())) return '播放器没有提供可操作的进度条。';
    if (!(await bar.isVisible())) await player.hover({ timeout: 1500 });
    const enabled = async () => await bar.isVisible() && await bar.isEnabled() && await bar.evaluate(element => {
        const dialog = [...document.querySelectorAll('dialog[open], [aria-modal="true"]')].find(
            node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
        return (!dialog || dialog.contains(element)) &&
            !element.closest('.vjs-disabled, .vjs-seeking-disabled, [aria-disabled="true"], [disabled], [inert]') &&
            getComputedStyle(element).pointerEvents !== 'none';
    });
    if (!(await enabled())) return '当前视频的进度条不可拖动。';
    // Align the viewport once. The retry reads new coordinates without scrolling again.
    await bar.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {});

    const confirm = async (tolerance) => {
        const deadline = Date.now() + 2100;
        do {
            await delay(250, undefined, { signal });
            const after = await readVideo(video);
            if (!after || after.source !== source) return null;
            if ((toEnd && after.ended) || (!after.seeking && Math.abs(after.time - destination) <= tolerance)) return after;
        } while (Date.now() < deadline);
        return null;
    };

    const pointerSeek = async current => {
        const box = await bar.boundingBox();
        if (!box || box.width < 2 || box.height < 1) return false;
        const stable = async () => {
            const next = await bar.boundingBox().catch(() => null);
            return next && ['x', 'y', 'width', 'height'].every(key => Math.abs(box[key] - next[key]) <= 1.25);
        };
        const point = fraction => ({
            x: box.x + Math.max(1, Math.min(box.width - 1, box.width * fraction)),
            y: box.y + box.height / 2
        });
        const end = point(destination / current.duration);
        const start = toEnd ? point(current.time / current.duration) : end;
        await page.mouse.move(start.x, start.y);
        await delay(100, undefined, { signal });
        if (!(await canSeek()) || !(await enabled()) || !(await stable())) return false;
        const onBar = await bar.evaluate((element, offsets) => {
            const doc = element.ownerDocument;
            const rect = element.getBoundingClientRect();
            return offsets.every(offset => {
                let hit = doc.elementFromPoint(rect.left + offset, rect.top + rect.height / 2);
                if (!hit || !element.contains(hit) || hit.closest('.vjs-big-play-button,.vjs-play-control')) return false;
                let win = doc.defaultView;
                let x = rect.left + offset;
                let y = rect.top + rect.height / 2;
                while (win !== win.parent && win.frameElement) {
                    const embedded = win.frameElement;
                    const outer = embedded.getBoundingClientRect();
                    x += outer.left + embedded.clientLeft;
                    y += outer.top + embedded.clientTop;
                    hit = embedded.ownerDocument.elementFromPoint(x, y);
                    if (hit !== embedded) return false;
                    win = embedded.ownerDocument.defaultView;
                }
                return true;
            });
        }, [start.x - box.x, end.x - box.x]);
        if (!onBar) return false;
        signal.throwIfAborted();
        await page.mouse.down();
        try {
            if (toEnd) {
                await page.mouse.move((start.x + end.x) / 2, start.y, { steps: 4 });
                if (!(await stable())) return false;
                await page.mouse.move(end.x, end.y, { steps: 4 });
                if (!(await stable())) return false;
            }
        } finally {
            await page.mouse.up();
        }
        return confirm(toEnd ? Math.max(2, 1.5 * current.duration / box.width) : 2);
    };

    for (let attempt = 0; attempt < (toEnd ? 2 : 1); attempt++) {
        if (!(await canSeek()) || !(await enabled())) return '当前视频的进度条不可拖动。';
        const current = await readVideo(video);
        if (!current?.ready || current.source !== source) return '当前视频已切换或无法拖动。';
        if (toEnd && current.ended) return '播放器已到末尾，等待学习通确认完成。';
        const after = await pointerSeek(current);
        if (after) {
            if (toEnd) return '进度条已拖到最右端，等待学习通确认完成。';
            return '播放器当前位置约 ' + Math.round(after.time) + ' 秒。';
        }
        if (toEnd) await delay(350, undefined, { signal });
    }

    if (toEnd && await canSeek() && await enabled()) {
        const current = await readVideo(video);
        if (!current?.ready || current.source !== source) return '当前视频已切换或无法拖动。';
        if (current.ended) return '播放器已到末尾，等待学习通确认完成。';
        const focused = await bar.evaluate(element => {
            if (element.tabIndex < 0) return false;
            element.focus({ preventScroll: true });
            return element.ownerDocument.activeElement === element;
        });
        if (focused) {
            signal.throwIfAborted();
            await page.keyboard.press('End');
            if (await confirm(1)) return '已用播放器的 End 键定位到末尾，等待学习通确认完成。';
        }
    }
    return toEnd ? '重试后播放器仍未接受末尾定位，继续按当前进度播放。' :
        '播放器未跳到指定位置，请查看网页上的进度条。';
}

async function requestPlayback(player, video, source, retry = false) {
    const current = await readVideo(video);
    if (!current || current.source !== source || current.ended || current.errorCode) return 'unavailable';
    if (!current.paused) return 'requested';
    const selector = retry ? 'button.vjs-play-control:not(.vjs-playing):visible' : 'button.vjs-big-play-button:visible';
    const trigger = player.locator(selector).first();
    if (await trigger.isVisible() && await trigger.isEnabled()) {
        const actionable = await trigger.click({ trial: true, timeout: 3000 }).then(() => true, () => false);
        const latest = await readVideo(video);
        if (!latest || latest.source !== source || latest.ended || latest.errorCode) return 'unavailable';
        if (!latest.paused) return 'requested';
        if (actionable) {
            const clicked = await trigger.click({ timeout: 1600 }).then(() => true, () => false);
            if (clicked) return 'requested';
        }
    }
    return video.evaluate(async (el, expected) => {
        if (el.currentSrc !== expected || el.ended) return 'unavailable';
        if (!el.paused) return 'requested';
        let timer;
        try {
            return await Promise.race([
                el.play().then(() => 'requested'),
                new Promise(resolve => { timer = setTimeout(() => resolve('buffering'), 5000); })
            ]);
        } catch (error) {
            return error.name === 'NotAllowedError' ? 'manual' : 'unavailable';
        } finally {
            clearTimeout(timer);
        }
    }, source, { timeout: 2000 }).catch(() => 'unavailable');
}

function playbackError(code) {
    const messages = {
        1: '播放器中止了媒体加载',
        2: '视频加载失败（播放器报告网络错误）',
        3: '视频无法解码',
        4: '播放器不支持视频源或视频源不可用'
    };
    return messages[code] || ('播放器报告媒体错误 ' + code);
}

async function playTask(page, chapterId, task, signal, guard, onPlayback, registerSeek) {
    await guard();
    const current = await capture(page, chapterId);
    const same = current.tasks.find(candidate => candidate.frame === task.frame && candidate.index === task.index);
    if (current.blockingQuiz) return questionRequired;
    if (!same || same.state !== 'pending' || same.frameUrl !== task.frameUrl ||
        same.iframeIndex !== task.iframeIndex || same.videoIndex !== task.videoIndex) return null;
    const video = await locateVideo(same);
    const before = await readVideo(video);
    if (!before?.ready || before.source !== task.media.source) return '视频尚未加载或发生切换';
    if (before.ended) return unconfirmedVideo;
    const pauseVideo = () => video.evaluate((el, source) => { if (el.currentSrc === source && !el.paused) el.pause(); },
        before.source, { timeout: 1000 }).catch(() => {});
    await guard();
    const player = video.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," video-js ")][1]');
    let request = await requestPlayback(player, video, before.source);
    if (request === 'manual') return '浏览器未允许自动播放，请在 Edge 中点播放';
    onPlayback(task, 'started');

    let time = before.time;
    let progressAt = Date.now();
    let endedAt;
    let advanced = false;
    let retried = false;
    let reportedRate;
    try {
        for (;;) {
            await delay(sampleInterval, undefined, { signal });
            await guard();
            const observation = await capture(page, chapterId);
            if (observation.blockingQuiz) {
                if (before.paused) await pauseVideo();
                return questionRequired;
            }
            const badge = observation.tasks.find(candidate => candidate.frame === task.frame && candidate.index === task.index);
            if (badge?.state === 'complete') {
                await pauseVideo();
                return null;
            }
            const media = await readVideo(video);
            if (!media || media.source !== before.source) return '播放器发生切换，待核对任务状态';
            if (media.errorCode) return playbackError(media.errorCode);
            if (media.ended) {
                endedAt ??= Date.now();
                if (Date.now() - endedAt >= 20000) return unconfirmedVideo;
                continue;
            }
            if (advanced && Number.isFinite(media.rate) && media.rate !== reportedRate) {
                reportedRate = media.rate;
                onPlayback(task, 'rate', reportedRate);
            }
            if (media.time > time) {
                progressAt = Date.now();
                if (!advanced) {
                    onPlayback(task, 'advanced');
                    await selectHighestPlaybackRate(player, video, media, signal);
                    const current = await readVideo(video);
                    if (current?.source === media.source && Number.isFinite(current.rate)) {
                        reportedRate = current.rate;
                        onPlayback(task, 'rate', reportedRate);
                    }
                    if (registerSeek) {
                        const canSeek = async () => {
                            await guard();
                            const snapshot = await capture(page, chapterId);
                            const stillPending = snapshot.tasks.some(card => card.frame === task.frame &&
                                card.index === task.index && card.state === 'pending');
                            return stillPending && !snapshot.blockingQuiz;
                        };
                        const seek = target => seekWithPlayer(page, player, video, before.source, target, signal, canSeek);
                        const outcome = await seek({ percent: 100 }).catch(error => {
                            signal.throwIfAborted();
                            if (error instanceof StudyContextChangedError || error.name !== 'TimeoutError') throw error;
                            return '进度条操作超时，继续按当前进度播放。';
                        });
                        onPlayback(task, 'seekEnd', outcome);
                        registerSeek(seek);
                    }
                }
                advanced = true;
            }
            time = media.time;
            const idle = Date.now() - progressAt;
            if (!advanced && !retried && media.paused && idle >= 8000 && badge?.state === 'pending') {
                await guard();
                retried = true;
                onPlayback(task, 'retry');
                request = await requestPlayback(player, video, before.source, true);
                if (request === 'manual') return '浏览器未允许自动播放，请在 Edge 中点播放';
            }
            if (advanced && idle >= 90000) {
                if (before.paused && !media.paused) await pauseVideo();
                return media.paused ? '播放中途暂停，请检查播放器' : '播放停滞，待人工核对';
            }
            if (!advanced) {
                if (media.paused && idle >= 18000) {
                    return request === 'unavailable' ? '播放器未能启动，请检查网页上的播放按钮' : '播放器仍处于暂停状态，视频时间没有推进';
                }
                const buffering = media.readyState < 3 || media.seeking;
                if (idle >= (buffering ? 45000 : 25000)) {
                    if (before.paused && !media.paused) await pauseVideo();
                    return buffering ? '播放器缓冲超时，视频时间没有推进' : '播放器报告正在播放，但视频时间没有推进';
                }
            }
        }
    } finally {
        registerSeek?.(null);
    }
}

function manualType(title) {
    if (/(?:章节|单元|课堂|课后|随堂)(?:测验|测试)|^测验$|答题|作业|考试|练习题/.test(title.replace(/\s/g, ''))) return questionRequired;
    if (/教材|课件|课文|阅读/.test(title)) return '教材或课件的完成条件待核对';
    return null;
}

function documentScroll(move) {
    const named = '#viewerContainer, #pdfViewer, #panView, #docContainer, .documentImg, .imglook, .docBox, .ppt-content, .pdf-viewer';
    const cloud = location.hostname === 'pan-yz.chaoxing.com' && /^\/screen\/v2\//.test(location.pathname);
    const canScroll = element => element.clientHeight >= 80 && element.clientWidth >= 140 &&
        element.scrollHeight - element.clientHeight > 8 && getComputedStyle(element).visibility === 'visible' &&
        (element === document.scrollingElement || /^(auto|scroll|overlay)$/.test(getComputedStyle(element).overflowY));
    const largest = nodes => nodes.filter(canScroll)
        .sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0];
    const pages = cloud ? [...document.querySelectorAll('[id^="anchor"]')].flatMap(element => {
        const number = Number(element.id.match(/^anchor([1-9]\d*)$/)?.[1]);
        return number && element.getClientRects().length ? [{ number, element }] : [];
    }) : [];
    const isNumberedViewer = pages.length > 0;
    if (cloud && !isNumberedViewer) return null;
    const last = pages.reduce((best, item) => !best || item.number > best.number ? item : best, null);
    let pageScroller;
    for (let parent = last?.element.parentElement; parent; parent = parent.parentElement) {
        if (canScroll(parent)) {
            pageScroller = parent;
            break;
        }
    }
    const known = !isNumberedViewer && largest([...document.querySelectorAll(named)]);
    const surface = isNumberedViewer ? pageScroller : known ||
        largest([document.scrollingElement, ...document.querySelectorAll('div,main,section,article')].filter(Boolean));
    const end = surface ? surface.scrollHeight - surface.clientHeight : 0;
    if (move && surface && surface.scrollTop < end - 2) {
        surface.scrollTo({ top: Math.min(end, surface.scrollTop + surface.clientHeight * 0.9), behavior: 'instant' });
    }
    const rect = !surface || surface === document.scrollingElement ? null : surface.getBoundingClientRect();
    const top = rect ? Math.max(0, rect.top) : 0;
    const bottom = rect ? Math.min(innerHeight, rect.top + surface.clientHeight) : innerHeight;
    const left = rect ? Math.max(0, rect.left) : 0;
    const right = rect ? Math.min(innerWidth, rect.left + surface.clientWidth) : innerWidth;
    const page = isNumberedViewer ? pages.find(item => {
        const box = item.element.getBoundingClientRect();
        return box.bottom > top + 2 && box.top < bottom;
    })?.number : null;
    const lastRect = last?.element.getBoundingClientRect();
    const lastVisible = !lastRect || (lastRect.top < bottom && lastRect.bottom <= bottom + 8);
    if (!surface && (!isNumberedViewer || !lastVisible)) return null;
    return {
        rank: isNumberedViewer ? 3 : known ? 2 : 1,
        area: Math.max(0, right - left) * Math.max(0, bottom - top), end,
        top: surface?.scrollTop ?? 0, atEnd: (!surface || surface.scrollTop >= end - 2) && lastVisible,
        cloud: isNumberedViewer, page, total: last?.number,
        lastPageY: lastRect?.top,
        point: { x: (left + right) / 2, y: (top + bottom) / 2 },
        step: Math.max(60, Math.floor((bottom - top) * 0.9))
    };
}

async function scrollDocumentTask(page, readTasks, task, signal, guard, onPlayback) {
    const viewer = await locateDocument(task);
    if (!viewer) return '课件查看器尚未加载';
    onPlayback(task, 'document');
    let scroller;
    let cloudScroller = false;
    let bottomSince;
    let lastEnd;
    let lastTop;
    let lastPageY;
    let announcedPage;
    let wheelMisses = 0;
    let lastMovement = Date.now();
    let reportedBottom = false;
    const started = Date.now();
    let deadline = started + 150000;
    while (Date.now() < deadline) {
        signal.throwIfAborted();
        await guard();
        const snapshot = await readTasks();
        if (snapshot.blockingQuiz) return questionRequired;
        if (snapshot.sectionComplete) return null;
        const card = snapshot.tasks.find(candidate => candidate.frame === task.frame && candidate.index === task.index);
        if (card?.state === 'complete') return null;
        if (!card || card.state !== 'pending' || card.frameUrl !== task.frameUrl ||
            card.documentIndex !== task.documentIndex || viewer !== await locateDocument(card)) return '课件任务卡片已切换';
        if (!scroller || scroller.isDetached() || !cloudScroller) {
            const frames = await activeFrames(viewer);
            const cloudFrames = frames.filter(frame => {
                const url = new URL(frame.url() || 'about:blank');
                return url.hostname === 'pan-yz.chaoxing.com' && /^\/screen\/v2\//.test(url.pathname);
            });
            const options = await Promise.all((cloudFrames.length ? cloudFrames : frames).map(async frame => ({
                frame, position: await frame.evaluate(documentScroll, false).catch(() => null)
            })));
            const selected = options.filter(option => option.position).sort((a, b) =>
                b.position.rank - a.position.rank || b.position.area - a.position.area)[0];
            scroller = selected?.frame;
            cloudScroller = !!selected?.position.cloud;
        }
        if (scroller) {
            let position = await scroller.evaluate(documentScroll, false).catch(() => null);
            if (position?.cloud && position.step > 0) {
                const stepsToBottom = Math.ceil(position.end / position.step);
                deadline = Math.max(deadline, started + 19000 + stepsToBottom * 2000);
            }
            if (position && !position.atEnd && position.cloud && position.area > 0) {
                const embedded = await scroller.frameElement().catch(() => null);
                const previous = position;
                if (embedded) {
                    try {
                        await embedded.hover({ position: position.point, timeout: 1500 });
                        signal.throwIfAborted();
                        await page.mouse.wheel(0, position.step);
                        await delay(300, undefined, { signal });
                        position = await scroller.evaluate(documentScroll, false).catch(() => null);
                    } catch (error) {
                        signal.throwIfAborted();
                        if (error.name !== 'TimeoutError' && !scroller.isDetached()) throw error;
                    } finally {
                        await embedded.dispose();
                    }
                }
                if (position && position.top === previous.top && position.lastPageY === previous.lastPageY) {
                    wheelMisses++;
                    if (wheelMisses >= 2) position = await scroller.evaluate(documentScroll, true).catch(() => null);
                } else {
                    wheelMisses = 0;
                }
            } else if (position && !position.atEnd && !position.cloud) {
                position = await scroller.evaluate(documentScroll, true).catch(() => null);
            }
            if (position) {
                if (position.top !== lastTop || position.end !== lastEnd || position.lastPageY !== lastPageY) lastMovement = Date.now();
                if (position.page && (announcedPage === undefined || position.page >= announcedPage + 10 || position.atEnd)) {
                    const nextPage = position.atEnd ? position.total : position.page;
                    if (nextPage !== announcedPage) {
                        onPlayback(task, 'documentProgress', nextPage + '/' + position.total);
                        announcedPage = nextPage;
                    }
                }
                if (position.atEnd) {
                    if (bottomSince === undefined || position.end !== lastEnd) bottomSince = Date.now();
                    if (!reportedBottom) {
                        onPlayback(task, 'documentEnd');
                        reportedBottom = true;
                    }
                    if (Date.now() - bottomSince >= 18000) return unconfirmedDocument;
                } else {
                    bottomSince = undefined;
                }
                lastTop = position.top;
                lastEnd = position.end;
                lastPageY = position.lastPageY;
            } else {
                scroller = undefined;
            }
        }
        if (bottomSince === undefined && Date.now() - lastMovement >= 14000) {
            return scroller ? '已找到课件滚动区域，但页面位置没有推进' : '未找到已加载的课件滚动区域';
        }
        await delay(450, undefined, { signal });
    }
    return bottomSince === undefined ? '课件未能滚到末页' : unconfirmedDocument;
}

async function handleTab(page, chapterId, signal, guard, onTasks, onPlayback, registerSeek,
    { videoTab, materialTab, quizTab, readChapter, allowUnmarkedDocument, answer }) {
    const processed = new Set();
    const reasons = new Set();
    const handleQuestion = async () => {
        if (!answer) return questionRequired;
        const issue = await answer();
        if (issue) return issue;
        const updated = await capture(page, chapterId);
        return updated.blockingQuiz ? '已点击提交，等待平台确认' : null;
    };
    const readTasks = async () => {
        const snapshot = await capture(page, chapterId);
        if (!readChapter || snapshot.blockingQuiz) return snapshot;
        const row = await readChapter();
        if (row?.state === 'complete') return { ...snapshot, sectionComplete: true };
        const pending = snapshot.tasks.filter(task => task.state !== 'complete');
        if (row?.state === 'pending' && row.remaining === 1 && pending.length === 1 &&
            pending[0].documentIndex >= 0 &&
            (pending[0].unlabeledTask || (allowUnmarkedDocument && pending[0].unmarkedDocument))) {
            return { ...snapshot, tasks: snapshot.tasks.map(task => task === pending[0]
                ? { ...task, state: 'pending', inferredDocument: true } : task) };
        }
        return snapshot;
    };
    for (;;) {
        const snapshot = await waitForTasks(readTasks, processed, signal, guard, videoTab, materialTab, quizTab);
        if (snapshot.blockingQuiz) {
            const issue = await handleQuestion();
            if (!issue) continue;
            reasons.add(issue);
            return { reasons: [...reasons], question: true };
        }
        if (snapshot.sectionComplete) return { reasons: [] };
        onTasks(snapshot.tasks);
        const candidate = snapshot.tasks.find(task => task.state === 'pending' &&
            (task.media?.ready || task.documentReady) && !processed.has(task.key));
        if (!candidate) {
            for (const task of snapshot.tasks) {
                if (task.state === 'pending' && task.media?.errorCode) reasons.add(playbackError(task.media.errorCode));
            }
            if (snapshot.inlineQuiz) {
                await guard();
                const issue = answer ? await answer() : questionRequired;
                reasons.add(issue || '已点击提交，等待平台确认');
            }
            if (!snapshot.tasks.length && !materialTab && !snapshot.inlineQuiz) reasons.add(videoTab ?
                '视频页签已打开，等待后仍未识别到任务卡片' : '没有识别到可核对的任务卡片');
            if (snapshot.tasks.some(task => task.state === 'unknown' ||
                (task.state === 'pending' && task.iframeIndex < 0 && task.videoIndex < 0 && task.documentIndex < 0))) {
                reasons.add('有任务的状态或处理方式待核对');
            }
            if (snapshot.tasks.some(task => task.state === 'pending' && !task.media?.errorCode && (task.iframeIndex >= 0 || task.videoIndex >= 0) &&
                !processed.has(task.key))) reasons.add('未完成视频的播放器未就绪');
            if (snapshot.tasks.some(task => task.state === 'pending' && task.documentIndex >= 0 && !processed.has(task.key))) {
                reasons.add('未完成课件的查看器未就绪');
            }
            return { reasons: [...reasons] };
        }
        processed.add(candidate.key);
        const reason = candidate.documentReady
            ? await scrollDocumentTask(page, readTasks, candidate, signal, guard, onPlayback)
            : await playTask(page, chapterId, candidate, signal, guard, onPlayback, registerSeek);
        if (!reason) continue;
        if (reason === questionRequired) {
            const issue = await handleQuestion();
            if (!issue) {
                processed.delete(candidate.key);
                continue;
            }
            reasons.add(issue);
            return { reasons: [...reasons], question: true };
        }
        reasons.add(reason);
        onPlayback(candidate, 'deferred', reason);
    }
}

async function waitForActive(page, isTarget, signal, guard, samples = 1) {
    const deadline = Date.now() + 14500;
    let consecutive = 0;
    let lastUrl;
    while (Date.now() < deadline) {
        signal.throwIfAborted();
        guard();
        const url = page.url();
        const rows = await page.locator(rowsSelector).evaluateAll(describeCatalog).catch(error => {
            if (/Execution context was destroyed|Cannot find context/i.test(error.message)) return [];
            throw error;
        });
        const selected = rows.find(row => row.active && isTarget(row));
        consecutive = selected ? (url === lastUrl ? consecutive + 1 : 1) : 0;
        if (consecutive >= samples) return selected;
        lastUrl = url;
        await delay(sampleInterval, undefined, { signal });
    }
    return null;
}

async function processCourse(page, { signal, guard, onCatalog, onSection = () => {}, onTasks = () => {},
    onPlayback = () => {}, onReview = () => {}, registerSeek, answerQuiz }) {
    await page.locator(rowsSelector).first().waitFor({ timeout: 45000, state: 'attached' });
    const processed = new Map();
    const rowKey = row => row.chapterId || (row.index + ':' + row.title);
    const detail = (row, reasons) => ({ title: row.title, remaining: row.remaining, reasons });
    const halted = async (rows, row, reasons) => {
        guard();
        const latest = await page.locator(rowsSelector).evaluateAll(describeCatalog).catch(() => []);
        const current = latest.find(item => rowKey(item) === rowKey(row)) || row;
        const pending = (latest.length ? latest : rows).filter(item => item.state !== 'complete');
        const earlier = pending.filter(item => rowKey(item) !== rowKey(row) && processed.has(rowKey(item)));
        return {
            status: 'incomplete', haltedAt: row.title,
            pending: pending.map(item => item.title),
            details: [detail(current, reasons), ...earlier.map(item => detail(item, processed.get(rowKey(item))))]
        };
    };
    for (;;) {
        signal.throwIfAborted();
        guard();
        const catalog = await page.locator(rowsSelector).evaluateAll(describeCatalog);
        if (!catalog.length) throw new Error('没有识别到可以核对进度的子小节');
        onCatalog(catalog);
        const unconfirmed = catalog.filter(row => row.state !== 'complete' && !processed.has(rowKey(row)));
        const candidate = unconfirmed.find(row => row.state === 'pending') || unconfirmed.find(row => row.active) || unconfirmed[0];
        if (!candidate) {
            await delay(sampleInterval, undefined, { signal });
            guard();
            const checked = await page.locator(rowsSelector).evaluateAll(describeCatalog);
            if (!checked.length) throw new Error('课程目录已不可用，请重新核对进度');
            if (checked.some(row => row.state !== 'complete' && !processed.has(rowKey(row)))) continue;
            const pending = checked.filter(row => row.state !== 'complete');
            const stableCatalog = checked.length === catalog.length && checked.every((row, index) => rowKey(row) === rowKey(catalog[index]));
            if (!pending.length && stableCatalog && catalog.every(row => row.state === 'complete')) return { status: 'complete' };
            if (!pending.length) continue;
            return { status: 'incomplete', pending: pending.map(row => row.title),
                details: pending.map(row => detail(row, processed.get(rowKey(row)) || ['目录未提供可确认的任务状态'])) };
        }
        const reasons = [];
        processed.set(rowKey(candidate), reasons);
        const isTarget = row => candidate.chapterId && row.chapterId
            ? candidate.chapterId === row.chapterId
            : row.index === candidate.index && row.title === candidate.title;
        const quizSection = manualType(candidate.title) === questionRequired;
        const canAnswer = title => answerQuiz && !/考试|交卷|试卷/.test((candidate.title + title).replace(/\s/g, ''));
        const mixed = candidate.remaining > 1 || /视频|课件|PPT/i.test(candidate.title);
        if (quizSection && !canAnswer(candidate.title) && ((!candidate.active && !mixed) || /考试|试卷/.test(candidate.title))) {
            reasons.push(questionRequired);
            onReview(candidate, reasons);
            continue;
        }
        onSection(candidate);
        if (!candidate.active) {
            guard();
            await page.locator(rowsSelector).nth(candidate.index).locator('.posCatalog_name').first()
                .click({ timeout: 5000 }).catch(error => { if (error.name !== 'TimeoutError') throw error; });
        }
        const activeRow = await waitForActive(page, isTarget, signal, guard, 2);
        if (!activeRow) {
            reasons.push('未能确认已切换到该小节');
            return halted(catalog, candidate, reasons);
        }
        if (activeRow.state === 'complete') {
            processed.delete(rowKey(candidate));
            continue;
        }

        const guardSection = async () => {
            if (!(await waitForActive(page, isTarget, signal, guard))) {
                throw new StudyContextChangedError('当前学习页已离开所选小节');
            }
        };
        const tabs = await page.locator(tabsSelector).evaluateAll(describeTabs);
        const skipQuiz = tab => manualType(tab.title) === questionRequired && !canAnswer(tab.title) &&
            ((!tab.active && !mixed && !/视频|课件|PPT/i.test(tab.title)) || /考试|试卷/.test(tab.title));
        for (const tab of tabs) {
            const type = manualType(tab.title);
            if (type && (type !== questionRequired || skipQuiz(tab)) && !reasons.includes(type)) reasons.push(type);
        }
        const playableTabs = tabs.filter(tab => !skipQuiz(tab));
        playableTabs.sort((a, b) => Number(b.title.includes('视频')) - Number(a.title.includes('视频')));
        for (const tab of (tabs.length ? playableTabs : [{ index: -1, title: '' }])) {
            await guardSection();
            const isActiveTab = async () => tab.index < 0 || (await page.locator(tabsSelector).evaluateAll(describeTabs))
                .some(item => (tab.id ? item.id === tab.id : item.index === tab.index) && item.title === tab.title && item.active);
            if (!(await isActiveTab())) {
                const target = tab.id ? page.locator('#' + tab.id) : page.locator(tabsSelector).nth(tab.index);
                const clicked = await target.click({ timeout: 5000 }).then(() => true, error => {
                    if (error.name !== 'TimeoutError') throw error;
                    return false;
                });
                if (!clicked) return halted(catalog, candidate, ['无法打开页签「' + tab.title + '」']);
                const switchDeadline = Date.now() + 8000;
                let switched;
                do {
                    await delay(sampleInterval, undefined, { signal });
                    switched = await isActiveTab();
                } while (!switched && Date.now() < switchDeadline);
                if (!switched) {
                    return halted(catalog, candidate, ['未能确认已切换到页签「' + tab.title + '」']);
                }
            }
            const materialTitle = tab.title || candidate.title;
            const readChapter = tabs.length <= 1 ? async () => (await page.locator(rowsSelector).evaluateAll(describeCatalog))
                .find(row => row.active && isTarget(row)) : undefined;
            const guardTab = async () => {
                await guardSection();
                if (!(await isActiveTab())) throw new StudyContextChangedError('当前学习页已离开所选页签');
            };
            const answer = canAnswer(tab.title) ? () => answerQuiz({
                page, chapterId: candidate.chapterId, identity: [rowKey(candidate), tab.id || tab.index],
                guard: guardTab, signal
            }) : undefined;
            const found = await handleTab(page, candidate.chapterId, signal, guardTab,
            tasks => onTasks(candidate, tab, tasks), (task, event, rate) => onPlayback(candidate, tab, task, event, rate),
            registerSeek, {
                answer,
                quizTab: manualType(tab.title) === questionRequired || (quizSection && tabs.length <= 1),
                videoTab: tab.title.includes('视频'),
                materialTab: /教材|课件|课文|阅读|PPT|PDF|讲义|文档/i.test(materialTitle),
                allowUnmarkedDocument: /^(?:PPT|PDF|课件|教材|讲义|文档|课文|阅读)(?:课件|资料|资源)?$/i.test(materialTitle.trim()),
                readChapter
            }).catch(error => {
                if (!(error instanceof StudyContextChangedError)) throw error;
                return { reasons: [error.message], contextChanged: true };
            });
            for (const message of found.reasons) {
                if (!reasons.includes(message)) reasons.push(message);
            }
            if (found.contextChanged) return halted(catalog, candidate, reasons);
            if (found.question) break;
            if ((await page.locator(rowsSelector).evaluateAll(describeCatalog)).some(row => isTarget(row) && row.state === 'complete')) break;
        }
        if (reasons.includes(questionRequired)) {
            await guardSection();
            const current = (await page.locator(rowsSelector).evaluateAll(describeCatalog)).find(isTarget);
            if (current?.state !== 'complete') onReview(current || candidate, reasons);
            continue;
        }
        if (!reasons.length) reasons.push('平台尚未确认剩余任务完成');
        const deadline = Date.now() + 9000;
        let latest = catalog;
        do {
            await delay(sampleInterval, undefined, { signal });
            guard();
            latest = await page.locator(rowsSelector).evaluateAll(describeCatalog);
            if (latest.some(row => isTarget(row) && row.state === 'complete')) break;
        } while (Date.now() < deadline);
        const current = latest.find(isTarget);
        if (!current || current.state !== 'complete') {
            onReview(current || candidate, reasons);
        }
    }
}

module.exports = { processCourse, activeFrames };
