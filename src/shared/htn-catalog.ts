// The v1 ordered methods and actions from the standalone HTN domain.
export interface Action {label:string;capability:string;result:string;evidence:string;needs?:string[];observe?:boolean;uses_materials?:boolean}
export interface Method {label:string;steps:string[];when?:[string,boolean|null][]}
export const families = {collect:"收集资料",compare:"比较选择",produce:"制作成果",repair:"诊断修复",transform:"转换整理"} as const;
export type Family = keyof typeof families;
export const actions: Record<string, Action> = {
  inspect_sources: {"label":"检查已有材料是否覆盖所需事实","capability":"source.read","result":"evidence_ready","evidence":"材料引用、所覆盖的事实、仍缺的证据","observe":true,"uses_materials":true},
  find_sources: {"label":"补齐证据并核对来源","capability":"source.search","result":"evidence_ready","evidence":"可追溯的来源和覆盖情况，或实查后仍缺的内容","observe":true},
  index_sources: {"label":"整理带出处的证据清单","capability":"source.organize","result":"deliverable","evidence":"证据清单及其来源","needs":["evidence_ready"]},
  clarify_criteria: {"label":"确认影响选择的比较标准","capability":"criteria.resolve","result":"criteria_ready","evidence":"有依据的比较维度或用户给出的偏好","observe":true},
  compare_direct: {"label":"根据现有证据直接提交比较报告","capability":"report.compare","result":"deliverable","evidence":"逐项比较、结论和引用","needs":["evidence_ready","criteria_ready"]},
  build_matrix: {"label":"按统一标准建立比较表","capability":"data.compare","result":"matrix","evidence":"带单位、出处和缺项标记的比较表","needs":["evidence_ready","criteria_ready"]},
  write_decision: {"label":"根据比较表写出选择依据","capability":"text.compose","result":"deliverable","evidence":"报告及其使用的比较表","needs":["matrix"]},
  compose: {"label":"按任务要求制作成果","capability":"artifact.create","result":"deliverable","evidence":"可检查的成果"},
  outline: {"label":"将验收要求映射到成果提纲","capability":"text.outline","result":"outline_ready","evidence":"含验收项的提纲"},
  write_artifact: {"label":"按提纲完成成果","capability":"text.compose","result":"deliverable","evidence":"可检查的成稿","needs":["outline_ready"]},
  reproduce: {"label":"确认故障的复现条件","capability":"issue.reproduce","result":"reproduced","evidence":"操作、期望与实测差异","observe":true},
  diagnose: {"label":"检验原因假设","capability":"issue.diagnose","result":"cause_known","evidence":"能够区分原因的检查结果","needs":["reproduced"],"observe":true},
  repair: {"label":"按已确认原因修复","capability":"issue.repair","result":"deliverable","evidence":"实际变更及其与原因的对应关系","needs":["cause_known"]},
  inspect_format: {"label":"识别输入格式和字段","capability":"format.inspect","result":"schema_known","evidence":"输入格式、字段和转换约束","observe":true,"uses_materials":true},
  convert: {"label":"转换并保留要求的数据","capability":"data.convert","result":"deliverable","evidence":"转换后的文件及行数或字段对应记录","needs":["schema_known"],"uses_materials":true},
};
export const methods: Record<string, Method[]> = {
  evidence_ready: [{"label":"优先核查现有材料","steps":["inspect_sources"],"when":[["evidence_ready",null]]},{"label":"从允许的来源补充证据","steps":["find_sources"]}],
  criteria_ready: [{"label":"补齐比较标准","steps":["clarify_criteria"]}],
  reproduced: [{"label":"观察原问题","steps":["reproduce"]}],
  cause_known: [{"label":"从复现结果定位原因","steps":["reproduced","diagnose"]}],
  schema_known: [{"label":"检查输入格式","steps":["inspect_format"]}],
  matrix: [{"label":"形成比较表","steps":["criteria_ready","evidence_ready","build_matrix"]}],
  outline_ready: [{"label":"形成提纲","steps":["outline"]}],
};
export const delivery: Record<Family, Method[]> = {
  collect: [{"label":"收集并整理证据","steps":["evidence_ready","index_sources"]}],
  compare: [{"label":"用现有比较能力直接完成","steps":["criteria_ready","evidence_ready","compare_direct"]},{"label":"先建表再形成结论","steps":["matrix","write_decision"]}],
  produce: [{"label":"直接制作","steps":["compose"]},{"label":"按提纲制作","steps":["outline_ready","write_artifact"]}],
  repair: [{"label":"确认原因后修复","steps":["cause_known","repair"]}],
  transform: [{"label":"按已知格式转换","steps":["schema_known","convert"]}],
};
export const checks: Record<Family,string> = {
  collect: "核对事实覆盖和来源可追溯性",
  compare: "核对比较口径、来源和推荐依据",
  produce: "逐项核对成果与验收要求",
  repair: "复测原问题并核对相关回归",
  transform: "检查字段映射、完整性和目标格式",
};
