# 项目约定

## 打包与发布时间

- **每次打包都必须刷新「设置 → 关于」里的最后编译时间**（`lib/data/build-info.json`）。这是固定要求，任何一次打包都不能漏。
- `npm run dist` / `dist:fast` / `dist:dir` 会在脚本开头调用 `scripts/stamp-build.js`。
- `electron-builder` 配置了 `beforePack: scripts/before-pack.js` 兜底：即使直接调用 `electron-builder`，也会在打包前重写时间戳。
- 发布统一用 `npm run release`：先跑数据层测试与开发版冒烟，通过后再打包；安装包产物不再跑第二次冒烟。
- 不生成便携版（portable）。
- 修改打包脚本时，必须保留 stamp 步骤，并确认 `lib/data/build-info.json` 仍在安装包内（`build.files` 已包含 `lib/**/*`）。

## 常用命令

- `npm start`：开发运行（「关于」显示“开发版（未打包）”）
- `npm test`：数据层测试
- `npm run test:ocr`：OCR 回归（横排/竖排/繁体/上下栏/双栏/倒置）
- `npm run smoke`：开发版界面冒烟
- `npm run dist:dir`：快速验证打包
- `npm run dist:fast`：快速安装包
- `npm run release`：正式发布（测试 + 冒烟 + 打包）

## 其他固定约定

- 全中文界面，学术纸感；示例数据只在首次运行时写入，不得自动复活。
- 史料一条一个 Markdown 文件；导出论据使用「文献出处 / 文献原文 / 文献笔记」标签。
- 引注悬停仅对知网 HTML 导入的文献生效；PDF/OCR/手动文献正文保持原样，注释只进列表。
- 知网导入的摘要放在正文顶部；基金、作者简介留在「笔记」。
