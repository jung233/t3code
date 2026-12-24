# T3 Code · raymond-branch

从 [GitHub Releases](https://github.com/jung233/t3code/releases) 下载同一版本的 Windows x64 EXE 和 Android ARM64 APK。文件校验值见 `SHA256SUMS.txt`。

## 从 233 版升级

- **电脑**　保存工作并退出 T3 Code，运行 EXE 原地升级。安装目录、项目、会话、网络身份和 WSL 功能沿用原配置。Windows 安装包采用个人构建，Authenticode 签名为空。
- **手机**　直接安装同签名 APK，保留配对和本地设置。安装官方 Android 版的手机，请先保存本地设置，再卸载并安装此分支。
- **后续版本**　桌面端使用内置更新。手机在 **Settings → About → Check for updates** 检查，确认后由 Android 安装。首次使用时按系统提示授予安装权限，再点一次检查更新。

## 选择电脑的连接方式

在 **Settings → Sharing & access** 选择一种方式。切换时先关闭当前模式，再开启目标模式。

- **Reuse system Tailscale**　推荐给已登录 Tailscale 的电脑。沿用本机账号，T3 Code 仅在本机 Tailscale IPv4 地址的 TCP 443 提供私有 TLS。手机使用二维码中的公钥校验证书。允许手机访问该端口，在 **Device access** 批准或撤销设备。
- **Embedded Tailscale**　T3 Code 使用专属节点。点 **Sign in** 登录，允许手机访问该节点的 TCP 443。用 **Device access** 批准或撤销设备。Windows 本机后端负责运行内嵌节点，WSL 运行时供 Linux 项目和终端使用。
- **Tailscale HTTPS Serve**　已启用 Tailscale HTTPS 的网络可选用空闲端口及系统签发的证书。电脑上的 **Authorized clients** 管理应用会话。

## 用手机接入

1. 打开 **Add environment**，启用 **Embedded Tailscale**，点 **Sign in to Tailscale** 加入电脑所在的网络。
2. 在电脑的 **Authorized clients** 创建配对链接。手机扫描二维码，核对目标并点 **Allow host**。
3. 电脑使用 **Reuse system Tailscale** 或 **Embedded Tailscale** 时，核对两端的八位设备码，在电脑点 **Approve**，再在手机点 **✓** 完成配对。使用 **Tailscale HTTPS Serve** 时，通过 HTTPS 地址和应用配对授权。
4. 切换电脑的连接方式或 HTTPS 端口后，为手机重新生成配对链接。回到前台时，手机会恢复已保存的节点和连接。

## 更新与隐私

[同步任务](https://github.com/jung233/t3code/actions/workflows/raymond-sync.yml) 每 12 小时合并官方主分支。[发版任务](https://github.com/jung233/t3code/actions/workflows/meshdesk.yml) 每天 UTC 00:17 检查一次，按发布时间选取最新的正式版或 Nightly，跳过中间版本。若标签对应的提交尚待同步，发版任务会先补合并，再按该标签构建，发布前再次核对提交。

版本格式为 `官方完整版本-raymond-branch-分支版本`。官方更新沿用分支版本，分支单独更新沿用最新官方版本号，分支版本从 `0.1` 依次递增。

本分支移除了官方产品统计、安装标识关联、连接追踪上传和移动崩溃上报。诊断记录保留在本地。更新连接 GitHub，私网连接 Tailscale，账号和模型服务依照用户选择连接各自的服务。
