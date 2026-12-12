'use strict';

const { createHash } = require('node:crypto');
const { realpathSync } = require('node:fs');
const net = require('node:net');

const directory = realpathSync.native(__dirname).toLowerCase();
const projectKey = createHash('sha256').update(directory).digest('hex').slice(0, 24);
const pipe = '\\\\.\\pipe\\xuexitong-' + projectKey;

async function listenForStop(onStop) {
    const server = net.createServer(socket => {
        let message = '';
        socket.on('error', () => socket.destroy());
        socket.setTimeout(2000, () => socket.destroy());
        socket.on('data', chunk => {
            message += chunk.toString('utf8');
            if (message.length > 5) return socket.destroy();
            if (message !== 'STOP\n') return;
            socket.setTimeout(0);
            onStop().then(
                () => socket.end('STOPPED\n'),
                () => socket.end('FAILED\n')
            );
        });
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(pipe, resolve);
    });
    return server;
}

function requestStop() {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(pipe);
        let response = '';
        socket.setEncoding('utf8');
        socket.setTimeout(60000, () => socket.destroy(new Error('等待关闭超时')));
        socket.on('connect', () => socket.write('STOP\n'));
        socket.on('data', chunk => { response += chunk; });
        socket.on('error', error => {
            if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) resolve(false);
            else reject(error);
        });
        socket.on('end', () => {
            if (response === 'STOPPED\n') resolve(true);
            else reject(new Error('运行中的程序未确认关闭'));
        });
    });
}

module.exports = { listenForStop, requestStop };
