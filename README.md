# jjz-cli

一个本地 npm CLI，用运行时传入的登录态和车辆/申请信息调用进京证接口。源码不包含 `Authorization`、车牌、身份证号等敏感信息。

## 安装与检查

```bash
npm run check
npm link
```

也可以不 link，直接：

```bash
node ./bin/jjz.js --help
```

## 敏感信息传入方式

推荐把敏感值放在本机 `.env` 或 shell 环境变量里，`.env` 已被 `.gitignore` 忽略。

```bash
cp .env.example .env
```

然后编辑 `.env`，至少填：

```bash
JJZ_AUTH='你的 Authorization'
JJZ_HPHM='你的车牌号'
```

也可以每次运行时传：

```bash
jjz state --auth '...' --hphm '你的车牌号'
```

## 登录集成

CLI 只保留北京通密码登录这一种方式。它会访问官方登录入口自动取得 `pubKey`，把图形验证码作为 `data:image/jpeg;base64,...` URL 打印出来；你打开这个 URL 看验证码并输入后，CLI 会自动完成北京通登录、交管 SSO token 获取、进京证 Authorization 换取和本地 session 保存。

```bash
jjz login --mobile '你的手机号'
```

完整链路：

```text
北京通账号密码 + 手动验证码 -> 北京通 code -> 交管 SSO token -> 进京证 Authorization -> 保存本地 session
```

登录成功后会写入 `.jjz-session.local.json`，后续可直接：

```bash
jjz state
jjz auto --yes
```

查看当前保存的 token 摘要：

```bash
jjz token
```

清除本地 session：

```bash
jjz logout
```

## 查询状态

```bash
jjz state
```

## 提交办理

默认会先依次调用校验接口，再提交 `insertApplyRecord`。

```bash
jjz apply --date 2026-07-06 --yes
```

如果不传 `--date`，CLI 会用 `checkHandle` 返回的第一个可选日期。

## 自动办理

`auto` 会查询当前状态：如果有“审核中”或“待生效”记录则跳过；如果无有效记录或已失效，则提交申请。

```bash
jjz auto --yes
```

可用 `--renew-days 1` 控制在到期前几天开始续办，默认 1 天。

## JSON 覆盖

接口字段有变化时，可用 JSON 文件覆盖最终提交体。文件中只放本机私有信息，不要提交仓库。

```bash
jjz apply --payload ./jjz.local.json --yes
```

示例：

```json
{
  "area": "你的进京区域名称",
  "jjdq": "区域代码",
  "xxdz": "详细地址",
  "sqdzgdjd": "申请位置高德经度",
  "sqdzgdwd": "申请位置高德纬度",
  "jjlk": "进京路口代码",
  "jjlkmc": "进京路口名称"
}
```

## 常用参数

- `--auth` / `JJZ_AUTH`: 抓包得到的 Authorization。
- `jjz login --mobile <phone>`: 模拟北京通密码登录；`pubKey` 会从官方登录入口 302 跳转地址自动解析。
- `--bjt-entry-url` / `BJT_ENTRY_URL`: 北京通 OAuth 登录入口，默认使用 HAR 中的交管 SSO 入口参数。
- `--app-id` / `JJZ_APP_ID`: 进京证 UserCenter 登录页 appId，默认 `300003`。
- `--user-type` / `JJZ_USER_TYPE`: 进京证 UserCenter 登录页 userType，默认 `Z`。
- `--source` / `JJZ_SOURCE`: 进京证 UserCenter 登录请求渠道，默认 H5 渠道。
- `--base-url` / `JJZ_BASE_URL`: 接口基础地址，默认 `https://jjz.jtgl.beijing.gov.cn:2443/pro/`。
- `--hphm` / `JJZ_HPHM`: 车牌号。
- `--hpzl` / `JJZ_HPZL`: 号牌种类，默认 `02`。
- `--jjzzl` / `JJZ_JJZZL`: 进京证种类，`02` 通常是六环外。
- `--date`: 进京日期，格式 `YYYY-MM-DD`。
- `--renew-days`: `auto` 模式下距离到期多少天内续办，默认 `1`。
- `--yes`: 真正提交申请；不传时只执行到预览和校验，不提交。

请只用于你本人/已授权车辆，并确认办理行为符合当前规则和平台条款。
