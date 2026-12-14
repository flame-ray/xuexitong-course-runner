'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { activeFrames } = require('./course_progress');
const { readQuestions, applyAnswer } = require('./quiz_page');
const { solve } = require('./quiz_api');

// Locate one submit control in the same form or quiz container as the entire question set.
function submissionTarget(items) {
    if (!items.length || /\/exam(?:-|\/)|\/testPaper/i.test(location.pathname)) return null;
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
    const owner = items[0].root.closest('form,.chapter-test,.video-quiz,.ans-videoquiz,.ans-video-quiz,#workForm');
    if (!owner && window === window.top) return null;
    if ([...document.querySelectorAll('[role=dialog],.layui-layer-dialog,.confirm-dialog')]
        .some(el => visible(el) && !el.contains(items[0].root))) return null;
    const scope = owner || document;
    if (items.some(item => !scope.contains(item.root))) return null;
    if (Array.from(scope.querySelectorAll('.TiMu,.questionLi,.question-item,.questionItem,[data-question-id],.exam-question'))
        .some(el => !items.some(item => item.root.contains(el) || el.contains(item.root)))) return null;
    if (Array.from(scope.querySelectorAll('input[type=radio],input[type=checkbox],textarea,input[type=text],[contenteditable=true]'))
        .some(el => visible(el) && !items.some(item => item.controls.includes(el)))) return null;
    const controls = Array.from(scope.querySelectorAll('button,a,input[type=submit],input[type=button],[role=button],#videoquiz-submit'))
        .filter(visible);
    const label = el => (el.innerText || el.value || '').replace(/\s/g, '');
    if (controls.some(el => /^(下一题|下一页|交卷|提交试卷|开始考试)$/.test(label(el)))) return null;
    const buttons = controls.filter(el => /^(提交|提交答案|提交并继续|提交作业|确认提交)$/.test(label(el)) &&
        !el.closest('[role=dialog],.layui-layer-dialog') &&
        (!el.form || items.every(item => el.form.contains(item.root))));
    if (buttons.length !== 1) return null;
    const button = buttons[0];
    if (button.tagName === 'A' && button.getAttribute('href') && !/^(#|javascript:)/i.test(button.getAttribute('href'))) return null;
    return button;
}

function checkSheet({ original, current, questions, answers, button, target }) {
    if (!button || button !== target || current.length !== questions.length ||
        !current.every((item, i) => {
            const saved = original[i];
            if (!item.writable || item.root !== saved.root || JSON.stringify(item.question) !== JSON.stringify(questions[i]) ||
                item.controls.length !== saved.controls.length || item.controls.some((el, j) => el !== saved.controls[j])) return false;
            if (!answers) return !item.skip;
            return item.controls.every((el, j) => item.question.options.length
                ? el.checked === answers[i].includes(j + 1) : el.value === answers[i][j]);
        })) return false;
    if (answers) {
        if (!button.isConnected || button.matches(':disabled,[aria-disabled=true],.disabled')) return false;
        button.click();
    }
    return true;
}

async function findFrame(page, chapterId, signal, guard) {
    const deadline = Date.now() + 10000;
    let previous;
    do {
        await delay(650, undefined, { signal });
        await guard();
        const frames = await activeFrames(page.mainFrame(), chapterId);
        const found = [];
        for (const frame of frames) {
            const list = await frame.evaluateHandle(readQuestions).catch(() => null);
            if (!list) continue;
            try {
                if (await list.evaluate(items => items.length)) found.push(frame);
            } finally { await list.dispose().catch(() => {}); }
        }
        if (found.length === 1 && found[0] === previous) return previous;
        previous = found.length === 1 ? found[0] : null;
    } while (Date.now() < deadline);
    return null;
}

async function waitForResult(frame, signal, guard) {
    // Only accept an explicit quiz confirmation that appeared after our own submit.
    let confirmed = false;
    for (let n = 0; n < 12; n++) {
        await delay(400, undefined, { signal });
        await guard();
        if (frame.isDetached()) return;
        const state = await frame.evaluate(allow => {
            const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
            const dialogs = [...document.querySelectorAll('[role=dialog],.layui-layer-dialog,.confirm-dialog')].filter(visible);
            if (!dialogs.length) return document.body.innerText.match(/提交成功|已提交|已完成作答/) ? 'done' : 'waiting';
            const dialog = dialogs[0];
            if (!allow || dialogs.length !== 1 || !/(确定|确认|是否).{0,10}提交/.test(dialog.innerText) ||
                /未答|漏答|尚有|考试|交卷|未完成|还有.{0,5}题/.test(dialog.innerText)) return 'blocked';
            const buttons = [...dialog.querySelectorAll('button,a,[role=button]')].filter(el => visible(el) &&
                /^(确定|确认|确认提交|确定提交)$/.test(el.innerText.trim()));
            if (buttons.length !== 1) return 'blocked';
            buttons[0].click();
            return 'confirmed';
        }, !confirmed).catch(() => 'blocked');
        if (state === 'confirmed') confirmed = true;
        if (state === 'done' || state === 'blocked') return;
    }
}

function createAutoQuiz(config, log) {
    if (!config) return undefined;
    const attempted = new Set();
    let disabled = false;
    return async function answer({ page, chapterId, identity, guard, signal }) {
        if (disabled) return '接口不可用，本门课程跳过答题';
        const handles = [];
        const keep = handle => { handles.push(handle); return handle; };
        try {
            const frame = await findFrame(page, chapterId, signal, guard);
            if (!frame) return '未定位到唯一测验区域';
            const location = frame.url();
            const original = keep(await frame.evaluateHandle(readQuestions));
            const { questions, issues } = await original.evaluate(items => ({
                questions: items.map(item => item.question),
                issues: [...new Set(items.map(item => item.skip || (!item.writable && '未识别到可填写控件')).filter(Boolean))]
            }));
            if (issues.length) return '测验待复核（' + issues.join('、') + '）';
            if (!questions.length) return '未识别到题目';
            const button = keep(await frame.evaluateHandle(submissionTarget, original));
            if (!button.asElement()) return '未找到唯一提交按钮或题目不全';
            const id = JSON.stringify([identity, questions]);
            if (attempted.has(id)) return '本次已处理过这组题，不重复提交';
            attempted.add(id);
            const snapshot = async () => {
                await guard();
                if (frame.isDetached() || frame.url() !== location ||
                    !(await activeFrames(page.mainFrame(), chapterId)).includes(frame)) throw new Error();
                signal.throwIfAborted();
                return keep(await frame.evaluateHandle(readQuestions));
            };
            const check = async answers => {
                const current = await snapshot();
                const target = keep(await frame.evaluateHandle(submissionTarget, current));
                signal.throwIfAborted();
                return frame.evaluate(checkSheet, { original, current, questions, answers, button, target });
            };
            const changed = '测验内容或选项发生变化，未提交';
            await delay(1200, undefined, { signal });
            if (!(await check())) return changed;
            log('已识别 ' + questions.length + ' 道题，正在请求答案。');
            const answers = [];
            for (const question of questions) {
                await guard();
                let result;
                try { result = await solve(config, question, signal); }
                catch (error) {
                    signal.throwIfAborted();
                    if (/接口|请求超时/.test(error.message)) disabled = true;
                    return error.message;
                }
                if (!result.answers.length) return '模型未能回答全部题目';
                answers.push(result.answers);
            }
            if (!(await check())) return changed;
            for (const [index, question] of questions.entries()) {
                const current = await snapshot();
                if (!await frame.evaluate(applyAnswer, { original, current, index, answers: answers[index], question })) return changed;
            }
            await delay(400, undefined, { signal });
            if (!(await check(answers))) return changed;
            log('已点击提交，等待学习通更新任务状态。');
            await waitForResult(frame, signal, guard);
            return null;
        } catch {
            signal.throwIfAborted();
            await guard();
            return '测验页面发生变化，未确认提交结果';
        } finally {
            await Promise.allSettled(handles.map(handle => handle.dispose()));
        }
    };
}

module.exports = { createAutoQuiz };
