# 本地行程区位图数据

地图以静态矢量和离线地名表呈现地点的大致相对位置。线段只表示途经顺序，不能用于实际导航。打开地图组件不发送位置。用户打开外部地图时，链接只带选中路段的起终点、交通方式和所需的来源标识。

## 底图与地名

- [Natural Earth 1:10m Cultural Vectors](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/) 公有领域数据。局部显示 roads、urban_areas 中外接矩形与收录车站周围 ±0.75° 范围相交的要素。以 0.005° 容差简化，按底图的 5 倍精度预投影。路网仅供参考，不包含实时数据或道路连通性。

- [Natural Earth 1:50m](https://www.naturalearthdata.com/downloads/50m-physical-vectors/) 公有领域数据。取 land、lakes、rivers_lake_centerlines 和 [admin_1_states_provinces_lines](https://www.naturalearthdata.com/downloads/50m-cultural-vectors/) 中的中国省级分隔线。以约 0.022° 容差简化，通过 d3-geo 球面墨卡托投影，原点 (0,0)，每度经度 100 单位，裁至 [6000,-8200] 至 [15400,500]，取整并转换为 SVG 相对路径，保存在 route-terrain.json。省级线条仅用于位置参考，不表示国界。
- [Natural Earth 1:10m Populated Places](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/) 公有领域数据。筛选主要中文地名和常用亚洲目的地，中心点坐标保留四位小数。
- [OurAirports](https://ourairports.com/data/) airports.csv 的定期航线机场，采用 IATA 代码和 WGS84 坐标，公有领域。部分常用机场另列中文名。西湖湖滨采用[湖滨音乐喷泉](https://mapcarta.com/N1256828035)的参考坐标，© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)。
- 坐标数据采用经度在前、纬度在后的排列。以下铁路站的公开参考坐标保留五位小数，取自对应车站资料。地名和坐标包保存在 route-atlas.json。资料核对日期为 2026-12-14。

- [北京南站](https://en.wikipedia.org/wiki/Beijing_South_railway_station)
- [北京西站](https://en.wikipedia.org/wiki/Beijing_West_railway_station)
- [北京站](https://en.wikipedia.org/wiki/Beijing_railway_station)
- [广州南站](https://en.wikipedia.org/wiki/Guangzhou_South_railway_station)
- [深圳北站](https://en.wikipedia.org/wiki/Shenzhen_North_railway_station)
- [南京南站](https://en.wikipedia.org/wiki/Nanjing_South_railway_station)
- [苏州站](https://en.wikipedia.org/wiki/Suzhou_railway_station)
- [西安北站](https://en.wikipedia.org/wiki/Xi%27an_North_railway_station)
- [成都东站](https://en.wikipedia.org/wiki/Chengdu_East_railway_station)
- [武汉站](https://en.wikipedia.org/wiki/Wuhan_railway_station)
- [杭州东站](https://en.wikipedia.org/wiki/Hangzhou_East_railway_station)
- [上海虹桥站](https://en.wikipedia.org/wiki/Shanghai_Hongqiao_railway_station)
- [上海站](https://en.wikipedia.org/wiki/Shanghai_railway_station)
- [重庆北站](https://en.wikipedia.org/wiki/Chongqing_North_railway_station)
- [广州东站](https://en.wikipedia.org/wiki/Guangzhou_East_railway_station)
- [天津站](https://en.wikipedia.org/wiki/Tianjin_railway_station)
- [长沙南站](https://en.wikipedia.org/wiki/Changsha_South_railway_station)
- [厦门北站](https://en.wikipedia.org/wiki/Xiamen_North_railway_station)
- [成都南站](https://en.wikipedia.org/wiki/Chengdu_South_railway_station)
- [杭州站](https://en.wikipedia.org/wiki/Hangzhou_railway_station)
- [南京站](https://en.wikipedia.org/wiki/Nanjing_railway_station)
- [福田站](https://en.wikipedia.org/wiki/Futian_railway_station)
- [深圳站](https://en.wikipedia.org/wiki/Shenzhen_railway_station)
- [郑州东站](https://en.wikipedia.org/wiki/Zhengzhou_East_railway_station)

## 外部地图

- [高德路径规划](https://lbs.amap.com/api/uri-api/guide/travel/route)与[坐标系约定](https://lbs.amap.com/api/uri-api/gettingstarted)
- [百度地图 Web 调起](https://lbsyun.baidu.com/docs/webapi?title=mapadjustment/uri/web)
- [Google 地图网址](https://developers.google.com/maps/documentation/urls/get-started)
