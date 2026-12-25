/** Host-enrolled declarations, never inferred from objective prose or executor output. */
export interface ArtifactRequirements {
 version:1;
 subjects:{id:string;kind:'git-commit'|'sha256';value:string}[];
 artifacts:{id:string;path:string;writer:string;requiredKeys:string[];allowedKeys:string[];identityFields:{field:string;subjectId:string}[]}[];
 tests:{path:string;role:'entry'|'helper'|'unknown';artifactIds:string[]}[];
}
export interface DshPlanningContract {
 version:1;contractHash:string;workspaceBaseline:string;snapshotDigest:string;
 subjects:ArtifactRequirements['subjects'];
 executorOutputs:{slot:string;operation:'publish'|'finalize';exactStringKeys:string[]}[];
 artifacts:{path:string;writers:string[];expectedShape:{state:'unknown'}|({state:'declared';declarationDigest:string}&ArtifactRequirements['artifacts'][number])}[];
 tests:{path:string;role:'entry'|'helper'|'unknown';artifactIds:string[]}[];
}
export interface ArtifactCheck {
 id:string;path:string;status:'passed'|'failed'|'unknown';code:string;
 treeHash:string;contractHash:string;sha256:string|null;observedKeys:string[]|null;
}

/** Describes deterministic host observations without claiming general semantic correctness. */
export function artifactCheckMessage(check:ArtifactCheck):string {
 const messages:Record<string,string>={ARTIFACT_MISSING:'登记的产物文件不存在。',ARTIFACT_JSON_INVALID:'完整文件不是合法 JSON。',ARTIFACT_OBJECT_REQUIRED:'登记的产物必须是 JSON 对象。',ARTIFACT_KEYS_MISMATCH:'文件字段与登记的必填键或允许键不一致。',ARTIFACT_IDENTITY_MISMATCH:'文件中的来源身份与登记主体不一致。',ARTIFACT_UNAVAILABLE:'当前文件不可读取，尚不能确认满足要求。',ARTIFACT_DECLARATION_SATISFIED:'登记的文件结构与来源身份检查通过；其他业务含义仍须核对。'};
 return messages[check.code]??'产物检查未能确认，请查看执行证据。';
}
