'use strict';

const { mkdir, readFile, rename, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');

const queueFile = path.join(__dirname, '.runtime', 'course-queue.json');
const courseKey = course => [course.courseId, course.clazzid, course.cpi].join(':');
const statuses = new Set(['waiting', 'complete', 'review', 'error']);

function selectCourses(input, courses) {
    if (input.toLowerCase() === 'all') return courses;
    const indices = new Set();
    for (const part of input.split(/[,，、]/)) {
        const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
        if (!match) throw new Error('请输入课程列表里的序号，例如 1,3-5，或输入 all。');
        const first = Number(match[1]);
        const last = match[2] ? Number(match[2]) : first;
        if (first < 1 || last < first || last > courses.length) throw new Error('有课程序号不在当前列表中。');
        for (let index = first; index <= last; index++) indices.add(index - 1);
    }
    return [...indices].map(index => courses[index]);
}

function createQueue(courses, allowSeek) {
    return { version: 1, allowSeek, items: courses.map(course => ({ id: courseKey(course), status: 'waiting' })) };
}

async function loadQueue() {
    try {
        const queue = JSON.parse(await readFile(queueFile, 'utf8'));
        if (queue?.version !== 1 || typeof queue.allowSeek !== 'boolean' || !Array.isArray(queue.items) ||
            !queue.items.length || queue.items.some(item => !item || typeof item.id !== 'string' || !/^\d+:\d+:\d+$/.test(item.id) ||
            !statuses.has(item.status) || (item.notes !== undefined &&
                (!Array.isArray(item.notes) || item.notes.some(note => typeof note !== 'string')))) ||
            new Set(queue.items.map(item => item.id)).size !== queue.items.length) {
            throw new Error('不支持的队列格式');
        }
        return queue;
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw new Error('无法读取上次队列，可以输入 batch 创建新队列。', { cause: error });
    }
}

async function saveQueue(queue) {
    await mkdir(path.dirname(queueFile), { recursive: true });
    const temporary = queueFile + '.' + process.pid + '.tmp';
    try {
        await writeFile(temporary, JSON.stringify(queue, null, 2) + '\n', { mode: 0o600 });
        await rename(temporary, queueFile);
    } finally {
        await rm(temporary, { force: true });
    }
}

module.exports = { courseKey, selectCourses, createQueue, loadQueue, saveQueue };
