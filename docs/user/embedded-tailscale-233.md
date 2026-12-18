# T3 Code · Embedded Tailscale · 233

这是 [jung233](https://github.com/jung233/t3code/tree/meshdesk) 基于 [pingdotgg/t3code](https://github.com/pingdotgg/t3code) 独立维护的非官方构建，与 T3 Tools 官方发行渠道相互独立。

## 安装

- **Windows x64**　保存工作并退出 T3 Code (Nightly)，直接运行 EXE 覆盖升级，沿用原安装目录、用户数据和 WSL 功能。安装包为无 Authenticode 签名的个人构建，可通过 `SHA256SUMS.txt` 核对文件。
- **Android ARM64**　APK 使用本分支的签名。已安装 233 测试版的手机可直接覆盖升级。已安装官方应用时，请先保存手机端所需的设置，再卸载旧应用、安装 APK 并重新配对。卸载会清除手机本地应用数据。
- 后续版本通过本仓库的 Releases 手动更新。

内嵌节点随 Windows 本机后端运行。安装包保留了上游的 WSL 运行时，用于在 Linux 环境中执行项目工具和终端命令。使用纯 WSL 模式时，请先切换到 Windows 本机后端再开启内嵌节点。

## 手机接入

1. 电脑打开 **Settings → Sharing & access**，开启 **Embedded Tailscale**，点 **Sign in** 登录已有的 Tailscale 网络。使用系统版 Tailscale HTTPS 的用户，可先在 T3 Code 里关闭该选项。
2. 手机点 **Add environment**，开启 **Embedded Tailscale**，点 **Sign in to Tailscale** 登录同一个网络。若组织启用了新设备审批，请管理员批准两端的 T3 Code 节点，并允许手机访问电脑节点的 TCP 443。
3. 电脑在 **Authorized clients** 创建配对链接，选择 **Embedded Tailscale**。用手机应用扫码，点右上角的 **✓** 提交，确认 **Allow host**。
4. 核对手机和电脑显示的八位设备码，电脑点 **Approve**，回到手机再点一次右上角的 **✓** 完成配对。配对链接过期后可重新生成。
5. 在电脑的 **Device access** 区域点 **Revoke** 可撤销对应设备的连接和授权。**Sign out** 用于清除该端的内嵌节点身份。

## 连接方式

两端分别使用应用专属节点，系统 VPN、默认路由和现有 Tailscale 客户端保留原配置。电脑通过内置辅助进程提供服务，远程使用时请保持 T3 Code 运行、电脑唤醒。手机在应用内转发已批准主机的请求。启用了 Tailscale HTTPS 的网络使用节点域名，其他网络通过二维码校验主机公钥并建立私有 TLS 连接。
