# 学习通课程助手

在 Windows 上使用 Microsoft Edge，读取学习通课程目录并继续处理待做的视频和课件。脚本按课程和班级核对入口，完成状态以学习通页面为准。

## 下载与启动

从 [Releases](https://github.com/flame-ray/xuexitong-course-runner/releases) 下载便携 ZIP，完整解压后双击下表中对应的文件。便携版自带 Node.js 和项目依赖，支持 Windows x64 和 ARM64。电脑需要安装 Microsoft Edge。

| 文件 | 作用 |
| --- | --- |
| [start.cmd](start.cmd) | 打开专用 Edge 窗口。首次使用时登录学习通，以后继续使用该窗口的登录状态。 |
| [start-existing-edge.cmd](start-existing-edge.cmd) | 连接已经打开的 Edge，沿用学习通登录，并优先读取已经打开的课程列表。 |
| [stop.cmd](stop.cmd) | 停止同一目录启动的实例。复用模式只关闭脚本打开的标签页。 |

复用 Edge 时，在已登录的 Edge 地址栏打开 **edge://inspect/#remote-debugging**，勾选 **Allow remote debugging for this browser instance**。启动后如果 Edge 弹出连接请求，点 **允许**。

在终端输入课程名，或输入 **list** 查看课程。遇到同名课程时，按班级选择序号。需要答题或平台尚未确认完成的任务会显示待核对原因。输入 **exit** 可退出。

## 从源码运行

安装 Node.js 20 或更新版本，在项目目录执行 **npm ci**，然后使用上表中的命令。专用 Edge 的本地登录状态保存在 **.runtime**，该目录已被 Git 忽略。
