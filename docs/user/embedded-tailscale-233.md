# T3 Code · raymond-branch

从 [GitHub Releases](https://github.com/jung233/t3code/releases) 下载同一版本的 Windows x64 EXE 和 Android ARM64 APK。文件校验值见 `SHA256SUMS.txt`。

## 从 233 版升级

- **电脑**　保存工作并退出 T3 Code，运行 EXE 原地升级。安装目录、项目、会话、网络身份和 WSL 功能沿用原配置。Windows 安装包采用个人构建，Authenticode 签名为空。
- **手机**　直接安装同签名 APK，保留配对和本地设置。安装官方 Android 版的手机，请先保存本地设置，再卸载并安装此分支。
- **后续版本**　桌面端使用内置更新。手机在 **Settings → About → Check for updates** 检查，确认后由 Android 安装。首次使用时按系统提示授予安装权限，再点一次检查更新。

## 选择电脑的连接方式

在 **Settings → Sharing & access** 选择一种方式。切换时先关闭当前模式，再开启目标模式。

- **Reuse system Tailscale**　推荐给已登录 Tailscale 的电脑。沿用本机账号，T3 Code 在本机 Tailscale IPv4 地址的 TCP 443 提供私有 TLS。手机使用二维码中的公钥校验证书。允许手机访问该端口，在 **Device access** 批准或撤销设备。
- **Embedded Tailscale**　T3 Code 使用专属节点。点 **Sign in** 登录，允许手机访问该节点的 TCP 443。用 **Device access** 批准或撤销设备。Windows 本机后端负责运行内嵌节点，WSL 运行时供 Linux 项目和终端使用。
- **Tailscale HTTPS Serve**　已启用 Tailscale HTTPS 的网络可选用空闲端口及系统签发的证书。电脑上的 **Authorized clients** 管理应用会话。

## 用手机接入

1. 打开 **Add environment**，启用 **Embedded Tailscale**，点 **Sign in to Tailscale** 加入电脑所在的网络。
2. 在电脑的 **Authorized clients** 创建配对链接。手机扫描二维码，核对电脑地址和公钥标识，点 **Trust host**。
3. 电脑使用 **Reuse system Tailscale** 或 **Embedded Tailscale** 时，核对两端的八位设备码，在电脑点 **Approve**，再在手机点 **✓** 完成配对。使用 **Tailscale HTTPS Serve** 时，通过 HTTPS 地址和应用配对授权。
4. 切换电脑的连接方式或 HTTPS 端口后，为手机重新生成配对链接。回到前台时，手机会恢复已保存的节点和连接。

## 局域网与隧道自动选择

Windows 使用 **Reuse system Tailscale** 或 **Embedded Tailscale** 时，Android 首次通过已批准的 Tailscale 连接保存电脑公钥标识和内网地址。已配对的设备升级后，先让手机通过隧道连上电脑一次。

- **电脑**　在 **Settings → Sharing & access → LAN access** 选择允许的内网 IPv4 地址。初始全部开启。第一次调整后，新增地址需手动开启。局域网 HTTPS 使用 TCP 49331，Windows 防火墙可在专用网络放行该端口。
- **手机**　连接时显示 **Checking connection…**。手机同时检查同网段的已知地址和 Tailscale，先通过验证的路线承载对话、历史记录、网页预览和附件。局域网连接沿用配对密钥，直连电脑并绕过 Wi-Fi 代理。
- **查看路线**　点首页右上角的 **Local** 或 **Tunnel**，查看当前 IP 和探测耗时。环境设置中可查看电脑公钥标识和已发现的地址。
- **重新放行**　电脑关闭某个 IP 时，该地址上的连接随即断开。手机收到拒绝后会记住该地址，继续检查其他路线。先在电脑重新开启 IP，再到手机的 **Settings → Environments → 对应环境 → Connection route** 点 **Allow and retry**。

## 更新与隐私

[同步任务](https://github.com/jung233/t3code/actions/workflows/raymond-sync.yml) 每 12 小时合并官方主分支。[发版任务](https://github.com/jung233/t3code/actions/workflows/meshdesk.yml) 每天 UTC 00:17 检查一次，按发布时间选取最新的官方 Nightly，跳过中间版本。若标签对应的提交尚待同步，发版任务会先补合并，再按该标签构建，发布前再次核对提交。

版本格式为 `官方完整版本-raymond-branch-分支版本`。官方更新沿用分支版本，分支单独更新沿用最新官方版本号，分支版本从 `0.1` 依次递增。

本分支移除了官方产品统计、安装标识关联、连接追踪上传和移动崩溃上报。诊断记录保留在本地。更新连接 GitHub，私网连接 Tailscale，账号和模型服务依照用户选择连接各自的服务。
