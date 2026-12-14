'use strict';

const { activeFrames } = require('./course_progress');
const { solve } = require('./quiz_api');

function readQuestions() {
    if (location.protocol !== 'https:' || !location.hostname.endsWith('.chaoxing.com')) return [];
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' &&
        !el.closest('[hidden],[aria-hidden="true"]');
    const text = el => (el?.innerText || '').replace(/\s+/g, ' ').trim();
    const selector = '.TiMu,.questionLi,.question-item,.questionItem,.question-box,.questionBox,.exam-question,' +
        '.ans-videoquiz,.ans-video-quiz,.video-quiz,.chapter-test,[data-question-id],fieldset';
    const title = '.Zy_TItle,.question-title,.questionTitle,.mark_name,.title,.stem,legend,[data-question-title]';
    const roots = [...document.querySelectorAll(selector)].filter(el => visible(el) && el.querySelector(title));
    return roots.filter(root => !roots.some(other => root !== other && root.contains(other))).flatMap(root => {
        const heading = root.querySelector(title);
        const stem = text(heading);
        if (!visible(heading) || !stem) return [];
        const find = pattern => [...root.querySelectorAll(pattern)].filter(visible);
        const choices = [...root.querySelectorAll('input[type=radio],input[type=checkbox]')];
        const labels = choices.map(el => el.labels?.[0] || el.closest('li,.option,.answer-item'));
        const optionSelector = '.Zy_ulTop > li,.Zy_ulBottom > li,.answerList > li,.mark_letter > li,.option,.answer-item,[data-option]';
        const rows = find(optionSelector).filter(el => !el.parentElement.closest(optionSelector));
        const native = choices.length >= 2 && labels.every(el => el && visible(el) && text(el)) &&
            choices.every(el => el.type === choices[0].type) && new Set(labels).size === labels.length;
        const options = (native ? labels : rows).map(text);
        const fields = find('textarea,input[type=text],input:not([type])');
        const controls = options.length ? (native ? choices : []) : fields;
        const multiple = choices.some(el => el.type === 'checkbox') || /多选|多项选择/.test(stem);
        const question = { stem, options, multiple, blanks: options.length ? 0 : fields.length };
        const issues = [];
        const content = [stem, ...options].join(' ');
        // Some pages render readable glyphs for different Unicode characters.
        // Never guess a replacement, especially for true/false statements.
        if ([heading, ...find('.font-cxsecret'), ...(native ? labels : rows)].some(el =>
            /cxsecret/i.test(getComputedStyle(el).fontFamily) || el.closest('.font-cxsecret')) ||
            (content.match(/[哯哫哰哵唃唂唁哸哾唅唀唣唡嗩唥嘮喚唘唪唧唨唩唦唎唫唭唬]/g) || []).length >= 3) {
            issues.push('疑似字形与原文不一致');
        }
        if (find('img,canvas,svg,video,audio').length) issues.push('题目区域包含图片或媒体');
        if (options.some(value => !value) || options.length === 1 ||
            (!options.length && (choices.length || /单选|多选|选择题/.test(stem)))) {
            issues.push('选项不完整（读到 ' + options.filter(Boolean).length + ' 项）');
        }
        if (JSON.stringify(question).length > 12000) issues.push('题目过长');
        const answered = choices.some(el => el.checked) || fields.some(el => el.value.trim()) ||
            root.querySelector('[aria-checked=true],.Zy_ulTop .cur,.Zy_ulTop .check_answer,.option.selected');
        const skip = answered ? '已有作答' : issues.join('、');
        // Radio groups can span multiple question containers. A click must never clear a different answer.
        const sharedGroup = choices.some(el => el.type === 'radio' && el.name &&
            [...document.querySelectorAll('input[type=radio]')].some(other =>
                other.name === el.name && other.form === el.form && !root.contains(other)));
        const writable = !sharedGroup && controls.length > 0 && controls.every(el => (visible(el) || native) && !el.matches(':disabled,[readonly]')) &&
            (!options.length || (!fields.length && choices.every(el => el.type === (multiple ? 'checkbox' : 'radio'))));
        return [{ root, controls, question, skip, writable }];
    });
}

function applyAnswer({ original, current, index, answers, question }) {
    const saved = original[index];
    const item = current[index];
    if (!item || item.root !== saved.root || item.skip || !item.writable ||
        JSON.stringify(question) !== JSON.stringify(item.question) ||
        item.controls.some((el, i) => el !== saved.controls[i])) return false;
    const fields = item.controls;
    if (question.options.length) {
        const targets = answers.map(n => fields[n - 1]);
        for (const el of targets) {
            if (!el?.isConnected || el.checked || el.disabled) return false;
            el.click();
        }
        return fields.every(el => el.isConnected && el.checked === targets.includes(el));
    }
    if (fields.length !== answers.length || fields.some((el, i) =>
        el.maxLength >= 0 && answers[i].length > el.maxLength || el.tagName === 'INPUT' && /[\n\r]/.test(answers[i]))) return false;
    for (const [i, el] of fields.entries()) {
        if (!el.isConnected || el.disabled || el.readOnly || el.value.trim()) return false;
        el.value = answers[i];
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return fields.every((el, i) => el.isConnected && el.value === answers[i]);
}

const clean = value => value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();

async function choosePage(context, ask, log) {
    const pages = context.pages().filter(page => {
        const url = new URL(page.url());
        return url.protocol === 'https:' && url.hostname.endsWith('.chaoxing.com') &&
            !['i.chaoxing.com', 'passport2.chaoxing.com'].includes(url.hostname);
    });
    if (pages.length < 2) return pages[0];
    for (const [i, page] of pages.entries()) {
        const title = await page.locator('title').first().textContent({ timeout: 1200 }).catch(() => '');
        log((i + 1) + '  ' + clean(title || '学习通') + '  ' + new URL(page.url()).hostname);
    }
    const number = await ask('选择要识别的学习通标签页序号（回车取消）：');
    return pages[Number(number) - 1];
}

async function assist(context, config, ask, log, signal) {
    if (!config) return log('请先输入 api 配置接口、模型和密钥。');
    const page = await choosePage(context, ask, log);
    if (!page) return log('未选择题目页。请在已连接的 Edge 中打开学习通题目。');
    const url = page.url();
    const frames = await activeFrames(page.mainFrame());
    const handles = [];
    const tasks = [];
    let number = 0;
    try {
        for (const frame of frames) {
            signal.throwIfAborted();
            const original = await frame.evaluateHandle(readQuestions).catch(() => null);
            if (!original) continue;
            handles.push(original);
            const items = await original.evaluate(list => list.map(({ question, skip, writable }) => ({ question, skip, writable })));
            for (const [index, item] of items.entries()) {
                number++;
                const { question, skip } = item;
                if (skip) {
                    log('跳过「' + clean(question.stem).slice(0, 45) + '」' + skip);
                    continue;
                }
                tasks.push({ ...item, index, number, frame, original, frameUrl: frame.url() });
                log('第 ' + number + ' 题  ' + clean(question.stem));
                question.options.forEach((option, i) => log('  ' + (i + 1) + '. ' + clean(option)));
            }
        }
        if (!tasks.length) return log('当前页没有识别到可处理的未答文字题。请检查题目是否加载，或切到其他题页。');
        log('将向 ' + new URL(config.url).origin + ' 发送上述 ' + tasks.length + ' 道题的文字和选项，每题请求一次，可能产生费用。');
        if (await ask('输入 send 获取参考答案，回车取消：') !== 'send') return;
        const writable = [];
        let solved = 0;
        for (const task of tasks) {
            signal.throwIfAborted();
            if (page.isClosed() || page.url() !== url || task.frame.isDetached() || task.frame.url() !== task.frameUrl) {
                return log('题目页已变更，已停止。请重新输入 ai。');
            }
            const { question } = task;
            const prefix = '第 ' + task.number + ' 题  ';
            let result;
            try { result = await solve(config, question, signal); }
            catch (error) {
                signal.throwIfAborted();
                log(prefix + error.message);
                if (/接口|请求超时/.test(error.message)) break;
                continue;
            }
            const { answers, reason } = result;
            const display = question.options.length ? answers.map(n => n + '. ' + question.options[n - 1]) : answers;
            log(prefix + (answers.length ? display.map(clean).join('、') : '待核对') + '  ' + clean(reason));
            if (!answers.length) continue;
            solved++;
            if (task.writable) writable.push({ task, answers, number: task.number });
        }
        log('获得 ' + solved + '/' + tasks.length + ' 道题的参考答案，请逐题核对。');
        if (!writable.length) return;
        log('可尝试填入第 ' + writable.map(item => item.number).join('、') + ' 题。网站可能自动保存，程序不点击提交。');
        if (await ask('核对后输入 fill 填入以上答案，回车仅查看：') !== 'fill') return;
        for (const { task, answers, number } of writable) {
            signal.throwIfAborted();
            const { index, frame, original, question } = task;
            if (page.isClosed() || page.url() !== url || frame.isDetached() || frame.url() !== task.frameUrl ||
                !(await activeFrames(page.mainFrame())).includes(frame)) return log('题目页已变更，停止填写。');
            const current = await frame.evaluateHandle(readQuestions);
            try {
                const ok = await frame.evaluate(applyAnswer, { original, current, index, answers, question }).catch(() => false);
                log('第 ' + number + ' 题' + (ok ? '已填入，请核对。' : '内容或控件变化，未能确认填写，请人工核对。'));
                if (!ok) break;
            } finally { await current.dispose().catch(() => {}); }
        }
    } finally {
        await Promise.allSettled(handles.map(handle => handle.dispose()));
    }
}

module.exports = { assist, readQuestions, applyAnswer };
