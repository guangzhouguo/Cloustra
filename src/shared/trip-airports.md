# 行程机场索引与当地时间

`trip-airports.ts` 读取同目录的 `trip-airport-data.json`。它在本地识别机场和换算时间。输入地名只用于匹配，不会因匹配操作而联网。索引中有机场并不意味着所选日期有客运航班或余票。

## 数据与许可

- [OurAirports 的开放数据](https://ourairports.com/data/)以公有领域方式提供。[airports.csv](https://ourairports.com/data/airports.csv) 快照日期为 2026-12-13 UTC，SHA-256 为 `64efa8612eb5b762d6e51554ed81c185be28513ece439704f20fc7a14e2feb9a`。
- [airportsdata 20261207](https://pypi.org/project/airportsdata/20261207/) 提供机场 IANA 时区和[多机场城市表](https://github.com/mborsetti/airportsdata/blob/main/README_IATA.rst)。使用的 Python wheel 的 SHA-256 为 `8cae9fd49850c14f905928b4ecfa66cf56e846ecedc4060ff7ca9edab8a530a9`。其 [MIT 许可证](https://github.com/mborsetti/airportsdata/blob/main/LICENSE) 和上游 mwgg/Airports 版权声明随索引的 `license` 字段保留，更新或分发数据时请一并保留。
- 时区规则来自运行环境的 `Intl.DateTimeFormat` 和 [IANA 时区数据库](https://www.iana.org/time-zones)。各地可能临时调整规则，以承运人的行程单为准。

## 索引的生成和维护

1. 选取 OurAirports 中标记有定期服务、IATA 代码为三个大写英文字母的机场，排除已关闭机场、直升机坪和热气球场。本次索引覆盖 233 个国家或地区的 4,079 个机场。
2. 按机场码关联 airportsdata 的 `airports.csv`。交叉核对坐标和地区，补齐未匹配机场的时区。对 HBT、GOY 和 OUI 等代码归属不一致的记录，采用本次 OurAirports 快照的所在地。中国内地机票按北京时间处理。按 371 个 IANA 时区分组，`zones` 的每三个字符对应一个独立机场码。
3. 以 `iata_macs.csv` 为多机场城市的基础，保留本次机场清单内的成员，并沿用成都 CTU 和 TFU 两场的城市查询。每个 `groups` 条目的成员使用同一时区。复用的城市码与机场码需要区别处理，例如输入“上海”包含 SHA 和 PVG，输入“SHA”只查询虹桥。纽约按该表包含 JFK 和 LGA，纽瓦克使用 EWR。
4. 以机场所在城市、机场全名和人工维护的中英文别名建立索引。`cities` 对应城市码，`sites` 对应机场码，`short` 仅在用户写有“机场”或航站楼标识时使用。去除同名冲突，不根据排序选定机场。例如“奥克兰”可指新西兰或美国的城市，应补充国家、地区或机场码。
5. 更新后运行 `node node_modules/vitest/vitest.mjs run tests/itinerary-airports.test.ts tests/itinerary-quotes.test.ts tests/itinerary-tongcheng.test.ts tests/itinerary-flight-search.test.ts`，核对所有机场码的唯一性、多机场城市的时区和接口行为。

## 时间规则

`localMinute` 将当地的 `YYYY-MM-DDTHH:mm` 转成从 Unix 纪元起计算的绝对分钟数。它按当地日期前后的时区偏移生成候选分钟，再换回当地时间核对。遇到夏令时跳过的分钟、无效日期或无效时区返回 `NaN`。时钟回拨造成同一时刻出现两次时取较早的一次。`localStamp` 进行反向换算，无效输入返回空字符串。查询结果、时间转换和格式化器均有容量上限。
