# 童装检验与放行台

本地模拟的成衣质量和仓储记录。所有物料、批号、检验项目、实验室、测量和阈值均为合成示例，不能用作实际国标合规判断。本工具不连接实验室或真实仓库。

- Node.js 22.23.4，锁定 Rollup 3.29.5、Playwright Core 1.56.0。
- `npm start`：在 http://127.0.0.1:4173 打开批次总览。可用 `?mode=full` 打开等价整包入口。
- `npm test`：运行质量、仓储、恢复及 HTTP 业务测试。
- `npm run build`：生成两个构建、分包清单和各资源大小。
- `npm run acceptance`：启动真实 Chromium，以冷缓存、400 像素和约 640 Kib/s 模拟下行比较两条完整业务链，并跑一遍 12-09 → 12-10 的制度换版：旧制度放行并出货 40 件，重启后按新制度复核在库余量、补检、重新签发放行，同时检查默认入口冷开普通成衣批检验页的脚本不超过 16 KiB。浏览器路径默认 /ms-playwright/chromium-1194/chrome-linux/chrome，可通过 CHROMIUM_EXECUTABLE 指定预装程序。

档案默认存入 `var/desk.json`；可用 TEXTILE_FILE 指定独立文件。一个本地服务进程负责一份档案。默认模拟角色魏工（检验）、韩工（处置）、林工（仓储）仅供本地演示。

## 办理

登记成衣批时必须提供款式所需的全部部件及物料批号。物料报告可同时用于引用该物料的不同成衣批。一个样品、一个检验项目可以有多版报告，最新版本参与当前判断；迟来的旧版归档。同版的不同内容拒收。每项报告须使用模拟目录规定的单位与方法。

全部应检项目通过后可签发放行单；主管也可明确暂扣。凭证冻结当时所用证据并可按原版本下载。新报告可能使现有放行需要复核；此时仍能查看旧凭证，库存不得再出库。当前确认必须基于操作者看到的报告集合和处置版次。

主管可登记合成制度的版本：生效日、适用范围与适用款式、各检验项目的上下限。生效日前的日子沿用上一版，生效日起（按当地操作日）改用新版本；已签凭证仍按签发当日记录的原项目、原限值和实测值可查。空着的限值沿用上一版，未勾选的项目自该版起不再要求。各批按当天版本重新判定：旧报告在新阈值下重新计算，新增项目须补报告；不因为旧版项目齐全就把未发货部分当作符合新要求。仓储出库、库存余额与追查状态都按操作当天适用的制度判定。

每次出库有全局不重复的交接单、交接方、数量及所依据的处置单；只能从实际剩余数量和当前放行余额中办理。物料追查同时展示使用批次、当前库存和已经发生的流向。重复办理使用相同的操作者、请求号和业务输入取得原回执。已签凭证及出库记录不随更正重写。默认入口冷开普通成衣批的检验项目页，累计脚本不超过 16 KiB。

## 公开 HTTP

- GET /api/catalog、/api/dashboard：模拟目录、当天适用制度及总览。
- GET /api/rules：制度版本列表与各款式当天适用版本。
- POST /api/rules：actor、request、effective、scope、styles、items（code、lower、upper）、note；仅放行主管可登记，同一生效日同一款式不可重复。
- POST /api/batches：actor、request、id、style、manufactured、quantity 和 parts（role、lot、supplier）。
- GET /api/batches/G-101：检验矩阵、处置历史和库存。
- POST /api/reports：actor、request、target（material 或 garment）、lot、code、method、unit、value、revision、document、laboratory、tested、note。
- GET /api/reports?target=material&lot=CT-21&code=metals：报告历史。
- POST /api/batches/G-101/decision：actor、request、expectedVersion、fingerprint、outcome（released 或 held）、note。
- GET /api/batches/G-101/certificate?version=1；加 download=1 可下载原凭证。/compare?before=1&after=2 比较新旧。
- GET /api/batches/G-101/stock；POST /api/batches/G-101/ship 提交 actor、request、reference、destination、quantity、expectedRemaining、decision、fingerprint。
- GET /api/trace/CT-21；/api/trace/CT-21/export 下载同一追查范围。

数量均为件，日期使用 YYYY-MM-DD。错误回复提供 code、message 和可选 detail。
