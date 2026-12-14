'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { endpoint } = require('./quiz_api');

const file = path.resolve(__dirname, '../.runtime/quiz-api.dpapi');

// Protect the entire record so a modified URL can't silently redirect a saved key.
function protect(data, decrypt) {
    const executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
        '$data=[Convert]::FromBase64String([Console]::In.ReadToEnd());' +
        '$result=[Security.Cryptography.ProtectedData]::' + (decrypt ? 'Unprotect' : 'Protect') +
        '($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);' +
        '[Console]::Write([Convert]::ToBase64String($result))';
    return new Promise((resolve, reject) => {
        const fail = () => reject(new Error('Windows 无法处理加密配置。'));
        const child = execFile(executable, ['-NoProfile', '-NonInteractive', '-Command', script],
            { windowsHide: true, timeout: 10000 }, (error, output) => {
                if (error || !output.trim()) return fail();
                resolve(Buffer.from(output.trim(), 'base64'));
            });
        child.stdin.on('error', fail);
        child.stdin.end(data.toString('base64'));
    });
}

async function loadApi() {
    const data = await fs.readFile(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
    });
    if (!data) return null;
    const value = JSON.parse((await protect(data, true)).toString('utf8'));
    if (endpoint(value.url) !== value.url || !value.model || !value.key || value.automatic !== true) {
        throw new Error('配置无效。');
    }
    return { url: value.url, model: value.model, key: value.key };
}

async function saveApi(value) {
    if (!value) return fs.rm(file, { force: true });
    const data = await protect(Buffer.from(JSON.stringify({ ...value, automatic: true })), false);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = file + '.' + process.pid;
    try {
        await fs.writeFile(temp, data, { flag: 'wx' });
        await fs.rename(temp, file);
    } finally {
        await fs.rm(temp, { force: true });
    }
}

module.exports = { loadApi, saveApi };
