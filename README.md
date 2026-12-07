# OncoVault 肿瘤临床病例与科研工作台

## 开始使用

将整个 `dist\OncoVault\` 文件夹复制到有写入权限的 Windows 电脑目录，保留其中的 `_internal\`，双击 `OncoVault.exe`。首次打开可看到 4 例标有“虚构示例”的病例。点击“新建病例”即可录入自己的病例。

桌面窗口使用 Microsoft Edge WebView2。运行时无法启动时，工作台会打开默认浏览器。此时请保留 OncoVault 提示窗口，结束使用后关闭浏览器标签页，再点击“确定”停止本地服务。正常桌面模式下，关闭主窗口即可退出。

## 数据与隐私

病例存放在程序旁的 `data\oncovault.db`，附件在 `data\attachments\`。迁移到另一台电脑前先关闭工作台，再复制整个 OncoVault 文件夹。每个数据目录同一时间只能打开一个工作台。

- **查房或投屏**时，默认开启的隐私护盾会隐藏姓名、住院号与联系方式。按 `Ctrl+Shift+P` 可以切换。护盾控制屏幕显示，磁盘上的数据库仍含真实身份信息。
- **科研导出**中，先选病例范围、指标和表格形式。宽表每例一行，纵向表按日期展开事件。检查脱敏预览，再下载 Excel 或 CSV。“打开导出目录”可找到 `data\exports\` 中的文件。
- **完整备份**在“设置与备份 → 备份与恢复”中创建，ZIP 副本保存在 `data\backups\`。它含身份映射、附件和已保存的模型密钥，请按原始病历保管。恢复会替换当前病例库与附件，操作前请先备份当前数据。

## 配置 AI 助手

打开“设置与备份”，选中服务商并填写模型名称。以下地址与应用内置配置一致。

| 服务商 | 服务地址 | 操作 |
| --- | --- | --- |
| 本地千问（Ollama） | `http://127.0.0.1:11434/v1` | 先启动本机 Ollama 并安装模型，再点击“保存并测试连接 / 探测模型”，选择已安装的模型并保存。 |
| Kimi | `https://api.moonshot.cn/v1` | 填写自己的 API Key 和账号可用的模型名称，保存并测试连接。 |
| DeepSeek | `https://api.deepseek.com/v1` | 填写自己的 API Key 和模型名称，保存并测试连接。 |
| 自定义 | 自己的 OpenAI 兼容服务地址 | 填写服务端提供的地址、模型名称及所需密钥。 |

在“AI 助手”中选择服务商和上下文范围。“查看脱敏预览”可检查将随提示词发送的内容。使用云端模型时，脱敏后的内容会发送给所选服务商。本机模型可在离线时运行。模型不可用时，“碎片文本智能建档”仍可通过规则提取常见指标，核对数值、单位和日期后再确认写入。

## 开发与打包

在项目根目录使用 PowerShell，准备 64 位 Python 3.13、Node.js 和 npm。下列命令会创建项目内虚拟环境、安装依赖并重新生成 Windows 发行目录。

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-desktop.txt
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\build_exe.ps1
```

构建脚本调用 `npm.cmd` 安装缺失的前端依赖，检查 TypeScript，并将前端产物和 Python 运行时一起打包。重建前请关闭正在运行的工作台。已有发行目录中的 `data\` 会保留。

- **日常开发**可运行 `scripts\dev.bat`，访问 `http://127.0.0.1:5173`。Vite 将 API 请求转发至本机 8000 端口。退出时在前后端两个终端分别按 `Ctrl+C`。开发数据位于项目根目录的 `data\`。
- **验证发行包**可在 PowerShell 中执行以下命令。自检使用独立的临时病例库；日志写入可执行文件旁的 `smoke-test.log`。

```powershell
$p = Start-Process .\dist\OncoVault\OncoVault.exe -ArgumentList '--smoke-test' -Wait -PassThru
$p.ExitCode
Get-Content .\dist\OncoVault\smoke-test.log
.\.venv\Scripts\pytest.exe -q
.\.venv\Scripts\python.exe -B frontend\tests\verify_spa.py
```
