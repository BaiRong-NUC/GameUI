# GameUI Studio

**面向游戏团队的自托管 UI 设计交付工作台。** 美术从 Photoshop 上传画板和切图，团队在浏览器里量尺寸、提意见、对比改动。发布后，研发可以按交付版本取回当时的素材。

[效果展示](#效果展示) · [快速启动](#快速启动) · [部署指南](#部署指南) · [Photoshop 插件](#photoshop-插件) · [交付流程](#交付流程) · [角色权限](#角色权限) · [备份与升级](#备份与升级) · [常见问题](#常见问题) · [开发与测试](#开发与测试)

## 效果展示

以下截图来自本地运行的 GameUI Studio。「云上旅途」是虚构的演示项目，画板、账号和评论均为示例数据。点击图片可查看原图。

**项目画布**　四张章节选择界面并排展示。左侧目录可查找和切换画板，双击画板进入标注视图。

[![云上旅途项目画布，展示云海启程、极光之谷、月影森林和日落峡湾四张画板](docs/screenshots/canvas.png)](docs/screenshots/canvas.png)

| 图层标注 | 评论协作 |
| --- | --- |
| [![选中启程按钮后显示位置、尺寸、四边间距与多倍率预览](docs/screenshots/inspect.png)](docs/screenshots/inspect.png) | [![在按钮上框选点击区域，右侧按编号查看评论和回复](docs/screenshots/review.png)](docs/screenshots/review.png) |
| 选中启程按钮，查看 `312 × 72 pt` 的尺寸和两侧 `84 pt` 的留白。 | 在按钮上拖框，和研发确认圆角按钮的点击范围。 |
| **版本比较** | **切图下载** |
| [![对照已确认的 V1 和 V2，查看启程按钮从白色改为章节主题色](docs/screenshots/history.png)](docs/screenshots/history.png) | [![画板标出五个切图区域，右侧可勾选切图、格式和平台倍率](docs/screenshots/slices.png)](docs/screenshots/slices.png) |
| 对照 V1 和 V2，定位启程按钮从白色改为章节主题色的改动。 | 勾选当前画板的 5 张切图，按 iOS 的 `@1x`、`@2x`、`@3x` 打包。 |

## 快速启动

服务端和网页由同一个 Node.js 进程提供。数据保存在本机的 SQLite 和文件目录中，无需单独部署数据库或构建前端。浏览和评审只需浏览器，美术从 Photoshop 上传时再安装插件。

准备 [Node.js 24 LTS 或更高版本](https://nodejs.org/en/download) 和 npm。将仓库检出到本机，在项目根目录执行以下命令。

```sh
node -v
npm -v
npm ci --omit=dev --include=optional
npm start
```

1. 在运行服务的电脑上打开 <http://127.0.0.1:3211/>。首次访问时填写管理员账号和强密码，点击「建立工作台」。
2. 在「项目库」新建项目。按 [Photoshop 插件](#photoshop-插件) 一节上传第一张画板。没有 Photoshop 也可以[生成可登录的示例项目](#保留一套可登录的示例数据)。
3. 按 `Ctrl+C` 停止前台服务。再次启动时沿用原数据目录即可保留账号和项目。

**机器上已有正式数据时**，请先指定新的空目录和独立端口。以下 PowerShell 命令适合在已安装依赖的 Windows 开发机上试用。启动日志会显示系统分配的实际端口。

```powershell
$env:GAMEUI_DATA = Join-Path $env:TEMP ("gameui-trial-" + [guid]::NewGuid())
$env:GAMEUI_HOST = '127.0.0.1'
$env:GAMEUI_PORT = '0'
npm.cmd start
```

这些变量只影响当前终端及其子进程。试用后关闭该终端，临时目录可按需保留。

## 部署指南

| 使用场景 | 启动方式 | 成员访问地址示例 |
| --- | --- | --- |
| 本机试用或开发 | `npm start` | `http://127.0.0.1:3211/` |
| 可信局域网共享 | Linux 后台脚本，绑定内网地址 | `http://192.168.1.50:3211/` |
| 团队域名访问 | Node.js 监听回环地址，Nginx 处理 HTTPS | `https://design.example.com/GameUI/` |

以下示例假设源码位于 `/srv/GameUI`，数据保存在部署账号的 `$HOME/gameui-data`。请替换示例 IP、域名和路径。**首次建站先只允许本机访问**，首个完成初始化的用户会成为工作台管理员。

### 1. 在 Linux 上启动服务

使用同一个普通账号安装依赖和管理进程。该账号需要能写入项目下的 `node_modules/`、`.gameui-run/` 以及数据和日志目录。后台脚本依赖 Bash、GNU coreutils、grep、`flock`（util-linux）和 `/proc`。

```bash
cd /srv/GameUI
node -v
npm -v
command -v flock
mkdir -p "$HOME/gameui-data"
GAMEUI_DATA="$HOME/gameui-data" ./tool/gameui.sh start
curl -fsS http://127.0.0.1:3211/api/session
```

首次启动时，脚本在缺少 `node_modules/.package-lock.json` 的情况下自动安装生产依赖。确保能访问 npm 仓库或已有完整缓存。`sharp` 依赖平台对应的原生图像库，请在目标机器安装依赖，避免从其他系统复制 `node_modules/`。

新库返回 `{"user":null,"setup":true}`。如果服务器没有桌面，可在自己电脑上建立 SSH 隧道，再打开 <http://127.0.0.1:13211/> 完成初始化。

```bash
ssh -N -L 13211:127.0.0.1:3211 deploy@192.168.1.50
```

建好管理员后，未登录请求中的 `setup` 应为 `false`。如果升级后又看到了创建管理员页面，先检查进程实际使用的数据目录。

### 2. 选择访问方式

#### 方式 A　局域网直连

先停止刚才的本机实例，再用**同一数据目录**绑定服务器内网 IP。只向需要访问的网段开放 TCP 端口 `3211`。

```bash
cd /srv/GameUI
./tool/gameui.sh stop
GAMEUI_HOST=192.168.1.50 GAMEUI_PORT=3211 GAMEUI_DATA="$HOME/gameui-data" \
  ./tool/gameui.sh start
curl -fsS http://192.168.1.50:3211/api/session
```

从成员电脑打开 `http://192.168.1.50:3211/`，登录后再生成邀请链接。`127.0.0.1` 指向访问者自己的电脑，`0.0.0.0` 只用于监听。HTTP 会明文传输登录和设计数据，跨网络访问建议使用 HTTPS。

#### 方式 B　Nginx 反向代理与 HTTPS

以下示例把工作台挂到 `https://design.example.com/GameUI/`，Nginx 和 Node.js 位于同一台主机。先完成管理员初始化，再切换服务配置。

```bash
cd /srv/GameUI
./tool/gameui.sh stop
GAMEUI_HOST=127.0.0.1 GAMEUI_PORT=3211 GAMEUI_DATA="$HOME/gameui-data" \
  GAMEUI_BASE_PATH=/GameUI GAMEUI_HTTPS=1 ./tool/gameui.sh start
curl -fsS http://127.0.0.1:3211/GameUI/api/session
```

将下面的 `location` 放入已配置域名和证书的 HTTPS `server` 块。上传大小与超时是示例值，按团队最大的交付包和网络速度调整。

```nginx
location = /GameUI {
    return 307 /GameUI/$is_args$args;
}

location /GameUI/ {
    proxy_pass http://127.0.0.1:3211;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 1024m;
    proxy_request_buffering off;
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;
}
```

- `proxy_pass` 末尾不加 `/`，让上游收到完整的 `/GameUI/` 路径。网页、`api/`、插件上传用的 `transfer/` 和静态文件都要经过这条规则。
- 保留外部 `Host` 和端口，供服务校验浏览器请求来源。`GAMEUI_HTTPS=1` 只给会话 Cookie 设置 `Secure`，TLS 证书和加密连接由代理处理。
- 如果工作台独占域名根路径，启动时省略 `GAMEUI_BASE_PATH`，只保留第二个 `location` 并把匹配路径改为 `/`。

检查配置并重载 Nginx，再从成员端验证外部地址。网页、邀请链接和 Photoshop 插件应使用同一访问入口。

```bash
sudo nginx -t && sudo systemctl reload nginx
curl -fsS https://design.example.com/GameUI/api/session
```

### 3. 配置与进程管理

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GAMEUI_HOST` | `127.0.0.1` | 可绑定内网 IP。`0.0.0.0` 监听所有 IPv4 网卡。 |
| `GAMEUI_PORT` | `3211` | 设为 `0` 自动分配端口，适合隔离试用。 |
| `GAMEUI_DATA` | 项目下的 `data/` | SQLite、文件库和导入任务数据。正式部署建议用独立的绝对路径。 |
| `GAMEUI_BASE_PATH` | 空，挂载在 `/` | 仅支持单级前缀，如 `/GameUI`。名称可含字母、数字、下划线和连字符，结尾不加 `/`。 |
| `GAMEUI_HTTPS` | `0` | 通过 HTTPS 访问时设为 `1`。普通 HTTP 直连保持 `0`。 |
| `GAMEUI_LOG` | `.gameui-run/gameui.log` | 仅后台脚本使用，追加记录 Node.js 标准输出和错误。 |

`./tool/gameui.sh start` 在后台运行，重复执行会显示当前 PID。`stop` 等待正在处理的请求结束，若提示仍有请求，请稍后重试。用 `tail -f .gameui-run/gameui.log` 查看日志，退出 `tail` 不会停止服务。

**切换配置用 `stop` 再 `start`。** `restart` 从 `.gameui-run/config` 恢复上次的监听地址、实际端口、数据目录、日志路径和 HTTPS 标记。脚本没有保存 `GAMEUI_BASE_PATH`，子路径部署每次重启都要显式传入。

```bash
# 根路径部署
./tool/gameui.sh restart

# 子路径部署，和上一条二选一
GAMEUI_BASE_PATH=/GameUI ./tool/gameui.sh restart
```

### 4. 可选的开机自启

长期运行可用 systemd 直接管理 Node.js。先停止脚本实例，确认已安装生产依赖，再将以下内容保存为 `~/.config/systemd/user/gameui.service`。用 `command -v node` 查出实际路径并替换 `ExecStart` 中的 `/usr/bin/node`。

```ini
[Unit]
Description=GameUI Studio

[Service]
WorkingDirectory=/srv/GameUI
Environment=GAMEUI_HOST=127.0.0.1
Environment=GAMEUI_PORT=3211
Environment=GAMEUI_DATA=%h/gameui-data
Environment=GAMEUI_BASE_PATH=/GameUI
Environment=GAMEUI_HTTPS=1
ExecStart=/usr/bin/node /srv/GameUI/server/main.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

这份配置对应方式 B。局域网直连时改成内网监听地址，并移除 `GAMEUI_BASE_PATH` 和 `GAMEUI_HTTPS` 两行。

```bash
systemctl --user daemon-reload
systemctl --user enable --now gameui
systemctl --user status gameui
journalctl --user -u gameui -n 80 --no-pager
```

如需在部署账号未登录时随系统启动，可由主机管理员为该账号执行 `loginctl enable-linger <部署账号>`。切换到 systemd 后使用 `systemctl --user restart gameui` 重启，停用后台脚本，避免两个进程同时操作同一数据目录。

## Photoshop 插件

### 安装与连接

需要 **Photoshop 2023（24.0）或更高版本**。登录后在顶部导航点击「PS 插件下载」，可查看当前版本和安装方式。插件更新后，所有启用账号会在「信箱 → 更新通知」收到更新说明和下载入口。

PS 2023 的画板列表使用原生滚动条。缺少完整像素读写接口时，插件会在临时合并副本上裁出画板预览，大文件可能需要更多时间和暂存空间。

| 安装方式 | 操作 |
| --- | --- |
| Windows 手动安装 | 解压 [GameUI-Delivery.zip](public/photoshop/GameUI-Delivery.zip)，将包含 `manifest.json` 的 `GameUI-Delivery` 文件夹放进 Photoshop 安装目录的 `Plug-ins`，保存工作并重启 Photoshop。 |
| Creative Cloud | 使用 [GameUI-Delivery.ccx](public/photoshop/GameUI-Delivery.ccx) 安装，按客户端提示完成操作。 |

1. 在 Photoshop 打开 PSD 或 PSB，从「增效工具 → GameUI 交付」打开面板。
2. 在「上传」页填写服务器地址，点击「测试连接」。只填 IP 时默认端口为 `3211`。使用 HTTPS、自定义端口或子路径时填写完整网址，如 `https://design.example.com/GameUI/`。
3. 用工作台账号登录，选择项目和分组。首次可用「未分组」，也可以新建自己的文件夹。选择设计平台和倍率，供网页换算标注单位。

### 标记切图

| 场景 | 面板操作 | 导出结果 |
| --- | --- | --- |
| 图标、文字或按钮按内容取图 | 选择图层或组，点击「紧贴元素切图」 | 使用元素边界，图层带 `-h-` 标记。 |
| 统一图标画布、保留透明边距 | 输入宽高，点击「框选切图」 | 创建 `-s-` 组和可调整的 `-slice-` 矢量矩形，按矩形范围导出。 |
| 取消某张切图 | 选择已标记对象，点击「取消当前标记」并重传画板 | 源稿恢复原名，新交付的切图列表随标记更新。 |

标记保留在源稿中，素材名称会去掉切图前缀。辅助框不参与画板预览和独立 PNG 导出。具体规则见 [Photoshop 切图行为](docs/Photoshop切图行为.md)。

## 交付流程

### 1. 建项目并邀请成员

工作台管理员新建项目并指定项目管理员。进入项目后选择「邀请项目成员」，选好美术、研发或访客角色，生成邀请链接并发给对应成员。新成员自行设置账号和密码，已有账号可登录后加入。项目邀请链接一次有效，七天过期，使用前可以撤销。

### 2. 上传并更新画板

美术在插件中选择「选中画板」或「该页全部画板」，点击「上传」。没有画板的文档可按文档名上传整图。等待后台解析完成后，可查看设计或点击「通知项目成员」，将更新发送到工作台信箱。

- **整理画布**时，项目默认展示所有成员的画板。点击文件夹会居中显示该文件夹及其子文件夹的画板。按住 Shift 点击可追加或取消选择，每个文件夹各有一个蓝框。点击画板或空白处可清除蓝框，点击「适配画布」可返回全览。美术移动或排列画板后，其他成员会同步看到新位置。
- 「移动至分组」会移出原分组，「添加至分组」则保留原来的分组关系。
- **只改了部分界面**时，选中对应画板上传即可。插件按来源文档、画板图层 ID 和目标分组关联历史。同名画板可以分别建档，改名后在原分组重传可延续历史。
- **在 Photoshop 删除过画板**时，上传「该页全部画板」可核对网站上遗留的记录。对照缩略图、曾用名和图层编号选择移除范围，拿不准时点「全部保留」。
- **切图跨画板移动**时，把原画板和目标画板一起提交。只上传目标画板可能与包外保留的图层 ID 冲突，服务会拒绝保存。

### 3. 标注与评审

双击画板，在「标注」中点击图层，查看位置、尺寸、间距、文字和样式。界面按设计平台和倍率显示 iOS 的 `pt`、Android 的 `dp` / `sp` 或 Web 的 CSS 像素。吸管可用于核对颜色。

按 `N` 或点击「添加评论」，在画板上点选位置或拖框，输入意见并发送。点击编号可以查看讨论、分层回复或通知项目成员。评论列表支持按成员和已读状态筛选，信箱中的通知可跳回对应版本和画板。

### 4. 比较改动并发布

在画板右上角打开「··· → 版本比较」，选择要查看的交付和对照版本。核对新增、修改、删除的内容，再在待确认草稿上点击「确认交付 Vn」，填写版本说明，最后点击「确认并发布」。发布确认以最近一次已确认交付为基准，首次发布显示全部新增。

**交付版本与素材版本分别计数。** 例如 V1 有 5 张切图，V2 只修改启程按钮。研发下载 V2 时仍能拿到完整的 5 张图，其中按钮使用素材 V2，其余 4 张沿用素材 V1。切回交付 V1 可以取回当时的按钮。

切图以 PS 图层 ID 区分，同名图层可以独立更新。只改名称或位置而图片内容相同时，沿用原素材版本。删除并重建图层会生成新 ID，变更记录会显示一次移除和一次新增。

网站下载切图时会去掉交付包自动添加的图层 ID。例如，图层 `icon_2` 的切图下载为 `icon_2.png`，方便在 Photoshop 中按原名替换。一次下载的多张切图在同一目录重名时，各自放入 `layer-图层ID/` 子目录。单独勾选其中一张即可直接取得原名文件。历史版本也使用这套命名规则。

### 5. 研发下载与 Unity 交接

| 需要的内容 | 在哪里取 |
| --- | --- |
| 单张或多张切图 | 「切图下载」中勾选素材，选择平台、倍率和格式。支持 PNG、JPG、WebP、AVIF、SVG、PDF。SVG 和 PDF 内嵌位图，不会自动生成矢量路径。 |
| 某次交付的整套切图 | 「··· → 版本比较」切换到已确认版本，点击「下载交付 Vn 切图包」。 |
| 历史素材、源稿或原始交付包 | 「··· → 源稿与素材」查看版本记录。实际可下载内容取决于该版保存的文件和账号权限。 |
| Unity 所需的贴图和布局 | 研发打开已发布版本的完整画板，在「切图下载 → 图层检查」底部点击「导出 Unity 布局」。管理员和美术也可从草稿导出，有编辑权限时对应的标签为「检查与编辑」。 |

Unity ZIP 包含 `manifest.json`、画板参考图和 `slices/` 下的 PNG。研发导出的参考图为 `preview.webp`，长边最多 1680 px。可下载的切图保留原始 PNG，其他可见图层使用预览图裁片，隐藏图层仅供预览。管理员和美术导出的参考图为 `design.png`。

以 `canvas` 中的原画板尺寸作为参考分辨率，按 `elements[].rectTransform` 创建 Canvas 子节点。`anchorMin` 和 `anchorMax` 均为 `(0.5, 0.5)`。`pivot` 默认为 `(0.5, 0.5)`，手动设置过中心点的切图使用自定义轴心。`anchoredPosition` 表示轴心相对画板中心的偏移，X 向右、Y 向上。普通切图包中的素材放在 `assets/`，由研发安排位置。

同一画板中，图层和切图的 PS 图层 ID 匹配时只导出一个节点，优先采用独立 PNG 的范围。缺少独立 PNG 时可使用合成图裁片。依赖背景的效果可参考 `compositeSprite`。仓库提供布局数据，Unity 场景创建、字体、材质和组件映射由项目端完成。

## 角色权限

同一个账号可以在不同项目担任不同角色。表中的预览范围包括草稿与已发布画板。**研发能看到草稿，发布后才可以下载该版切图和切图包、导出 Unity 布局。**

| 身份 | 管理与协作范围 | 下载范围 |
| --- | --- | --- |
| 工作台管理员 | 全部项目，创建和删除项目、任命项目管理员、管理账号、重置密码 | 源稿、画板原图、草稿和已发布切图、切图包、Unity 布局 |
| 项目管理员 | 所负责项目的成员、分组、文件、版本和发布 | 所负责项目的全部设计下载项 |
| 美术 | 在自己的分组和本人创建的未分组文件中上传、维护和发布 | 已加入项目的源稿、原图、切图、切图包和 Unity 布局 |
| 研发 | 查看标注、参与讨论、核对版本和通知成员 | 已发布版本的切图、切图包和 Unity 布局 |
| 访客 | 查看画板、标注和切图预览，参与评论与回复 | 无下载权限 |

- 工作台管理员可为同一项目指定多位项目管理员。移出项目后，原成员的历史署名和设计文件保留。修改角色后，后续项目请求按新权限处理。
- 点击显示名可以改名。普通成员提交申请后由管理员在信箱审核。改名后，网页和插件都使用新名字与原密码登录。
- 所有登录成员可查看数据大屏。项目库可查看项目的文件数、存储占用、版本分支数和交付版本数。

### 删除与撤销

| 操作 | 影响 |
| --- | --- |
| 从项目画布删除画板 | 可在当前画布右下角撤回。离开项目画布后撤销失效，系统清理对应草稿中的画板、切图、评论和独占文件。已发布快照保留。 |
| 删除某次交付 | 工作台管理员、项目管理员或提交该版的美术可操作。确认前核对标注数量、剩余最新版和比较基准。确认后该版及其标注永久删除。 |
| 删除分组 | 先处理子分组。删除后直属文件移至「未分组」。 |
| 删除整个项目 | 仅工作台管理员可操作。核对影响范围并输入完整项目名称，建议先备份。 |

素材按内容复用。删除一版后，其他版本仍在使用的文件会保留。独占文件在数据库事务提交后回收，失败项会进入重试队列。SQLite 也会复用已释放的页，因此磁盘占用未必立即下降。

PSD / PSB 源稿按内容分块保存，下载时由该版本的分块索引还原原件。「历史版本」中的 `+` 表示该版新增写入的内容量，`≈` 表示根据现存版本估算。总占用对重复内容只计算一次，数据库索引和日志另计。

## 备份与升级

**备份整个 `GAMEUI_DATA` 目录。** `studio.sqlite` 存放账号、会话、权限、评论和版本关系，`blobs/` 存放文件内容。若存在 `-wal`、`-shm` 文件也要一起保留。请限制备份读取权限，并将副本存到独立存储。

以下示例适用于脚本管理的根路径部署。先等待上传完成，确认没有其他实例使用该目录。每一步成功后再继续。

```bash
cd /srv/GameUI
./tool/gameui.sh stop
umask 077
mkdir -p "$HOME/gameui-backups"
backup="$HOME/gameui-backups/gameui-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -C "$HOME/gameui-data" -czf "$backup" .
tar -tzf "$backup" > /dev/null
git rev-parse HEAD
git pull --ff-only
npm ci --omit=dev --include=optional
./tool/gameui.sh restart
curl -fsS http://127.0.0.1:3211/api/session
```

子路径部署将最后两条命令换成 `GAMEUI_BASE_PATH=/GameUI ./tool/gameui.sh restart` 和对应的 `/GameUI/api/session` 检查。使用 systemd 时，停服和启动分别用 `systemctl --user stop gameui`、`systemctl --user start gameui`。

**验证恢复**时，在独立目录解压备份，用与备份匹配的源码和依赖在回环地址启动。以下命令在刚才设置了 `backup` 的终端执行。

```bash
restore_dir=$(mktemp -d)
tar -xzf "$backup" -C "$restore_dir"
GAMEUI_HOST=127.0.0.1 GAMEUI_PORT=0 GAMEUI_DATA="$restore_dir" \
  GAMEUI_HTTPS=0 GAMEUI_BASE_PATH='' npm start
```

打开日志里的地址，检查原账号登录、项目列表、历史画板和切图下载。按 `Ctrl+C` 退出验证实例。需要回滚时，将停服前记录的代码版本与同一时间的完整数据副本配套使用。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| 服务器本机可以访问，其他电脑打不开 | 检查 `GAMEUI_HOST`、实际监听端口、防火墙和访问地址。从成员电脑请求 `/api/session`，确认请求能到达服务器。 |
| 部分成员遇到 504 | 在出错电脑执行 `curl.exe --noproxy "*" --max-time 8 http://192.168.1.50:3211/api/session`。直连成功时检查系统代理、浏览器代理和内网绕过规则。代理端还要为约 24 秒的 `/api/changes` 长轮询留足读取时间。 |
| `/GameUI/` 或静态文件返回 404 | 默认入口是 `/`。核对 `GAMEUI_BASE_PATH`、重启参数和 Nginx 的 `proxy_pass`，确保前缀只出现一次。 |
| 登录后又回到登录页，或提示请求来源无效 | 核对访问协议、`GAMEUI_HTTPS` 和代理转发的 `Host`，尤其是非默认端口。 |
| 插件提示连接失败 | 在登录页点「测试连接」，插件会匿名访问 `/api/session`。在同一台电脑的浏览器打开工作台地址加 `/api/session`，若能看到用户和初始化状态，请检查 Photoshop 的出站规则与系统代理。若浏览器也无法访问，请核对服务器地址、端口和局域网连接。 |
| 插件上传报 413 | 检查代理的上传限制、`transfer/` 路径和临时磁盘空间。 |
| 切图列表为空或只能预览 | 先确认目标图层已标记且重新上传，再检查当前版本是否已发布、账号是否具有下载权限。 |
| 提示连续 120 秒未收到数据 | 检查网络后重新上传。工作台按接收数据的间隔计时，大文件可以持续上传超过 120 秒。 |
| Linux 提示 `sharp` 加载失败 | 在目标系统的项目根目录重新执行 `npm ci --omit=dev --include=optional`，核对 Node.js 版本和 CPU 架构。 |

### 旧数据与源稿兼容

- 旧版便携程序的 `hub.sqlite` 与 `files/` 请随原程序整套保留。旧账号、成员、评论、人工排布、版本链和回收站仍需通过旧程序查看。
- 旧交付包缺少范围时，局部更新会保留包外画板，完整替换会移除新包中缺少的画板及切图。处理旧包时先核对移除清单。
- 独立 PSD / PSB 解析需要可解码的 RGB、8 位合成图。蒙版、剪贴、混合模式和图层效果可能依赖背景，独立渲染结果请与 Photoshop 保存的合成预览核对。
- 旧交付缺少标注属性时，用同一源稿按原范围和倍率重导 ZIP。先运行 `node tool/restore-inspection.mjs 数据目录 交付ID 重导.zip` 只读核对。备份并确认匹配后，追加 `--apply` 补录属性。补录结果单独存储，版本比较仍使用原始快照。

## 开发与测试

| 目录 | 用途 |
| --- | --- |
| [server/](server/) | Express 服务、账号权限、SQLite 存储、导入解析、评论和交付接口 |
| [public/](public/) | 浏览器端页面、画布与标注工具、素材库和插件安装包 |
| [photoshop-panel/](photoshop-panel/) | Photoshop UXP 面板、切图标记、画板关联与上传 |
| [tool/](tool/) | Linux 生命周期脚本、插件打包和历史标注补录工具 |
| [tests/](tests/) | 服务端回归、合成样例与真实浏览器验收 |
| [docs/](docs/) | 界面截图、切图说明与历史验收记录 |

在独立的开发目录安装完整依赖。`npm ci` 会重建 `node_modules/`，请避开运行中的正式实例。

```sh
npm ci --include=dev --include=optional
npm run format:check
npm test
npm run test:browser
```

浏览器测试使用 `playwright-core`，默认调用本机 Edge，也可用 `GAMEUI_BROWSER` 指定 Chromium 可执行文件。发布面板新版时，递增 `photoshop-panel/manifest.json` 中的 `version`，运行 `npm run package:photoshop`，将 `public/photoshop/` 中的 ZIP 和 CCX 一起部署。工作台在启动和安装包变动时核对版本，两种安装包版本一致后，每个版本只通知一次。安装后重启 Photoshop 验证。

### 保留一套可登录的示例数据

没有 Photoshop 时，可以用联合验收脚本在本地生成包含多角色、评论和历史版本的测试项目。以下 PowerShell 命令在安装开发依赖后执行。

```powershell
$env:GAMEUI_INTEGRATION_PREVIEW = Join-Path $PWD '.test-runs\integration'
node --test tests/workspace-invites.browser.test.js
```

测试结束后，终端会输出本次生成的独立目录，`evidence/` 下可查看验收截图。将下方 `gameui-invite-ui-XXXXXX` 替换为实际目录名。

```powershell
$env:GAMEUI_DATA = Join-Path $env:GAMEUI_INTEGRATION_PREVIEW 'gameui-invite-ui-XXXXXX\data'
$env:GAMEUI_HOST = '127.0.0.1'
$env:GAMEUI_PORT = '0'
npm.cmd start
```

测试最后会修改账号名并重置成员密码，`preview-login.txt` 第一行记录的是初始账号名。**完成全部测试后**，用「工作台负责人」和该文件第二行的随机密码登录管理员账号。要体验跨项目权限，可用「远山美术」登录，测试密码为 `123`，在项目 A 是研发，在项目 B 是访客。

示例库含测试账号和临时凭据，仅用于本机试用。更多历史测试环境和已知限制见 [验收记录](docs/验收.md)。
