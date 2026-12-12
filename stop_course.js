'use strict';

const { requestStop } = require('./instance');

requestStop().then(stopped => {
    console.log(stopped ? '已停止当前目录的实例。' : '此目录没有正在运行的实例。');
}).catch(error => {
    console.error('停止失败：' + error.message);
    process.exitCode = 1;
});
