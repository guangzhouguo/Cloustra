import type {ProviderIssue} from '../../shared/trip-links.js';
import {GoogleFlightPageError} from './google-flight-page.js';
import {ProviderQueryError} from './provider-results.js';

// Return only fixed local copy. Errors can contain raw page text, account
// details, signed links or a query string with an API key.
export function providerFailure(name:string,reason:unknown):{issue?:ProviderIssue;notice:string}{
  if(reason instanceof ProviderQueryError){
    const issue=reason.issue;
    return {issue,notice:name+({
      station:'未识别车站，请填写完整站名后重查。',
      date:'未能核实所选日期，请在原站核对开售时间和班次。',
      busy:'查询繁忙，请稍后重试。',
    })[issue]};
  }
  if(reason instanceof GoogleFlightPageError){
    const issue=({limited:'limited',slow:'timeout',busy:'busy',format:'invalid',launch:undefined,offline:undefined} as const)[reason.reason];
    return {issue,notice:new GoogleFlightPageError(reason.reason).message};
  }
  const code=reason instanceof Error&&'httpStatus' in reason?reason.httpStatus:undefined;
  if(code===429)return {issue:'limited',notice:name+'暂时限制查询，请稍后再试或在原站核实。'};
  if(code===401||code===403)return {issue:'denied',notice:name+'拒绝访问，请核对授权或前往原站。'};
  if(code===408||code===504||reason instanceof Error&&reason.name==='TimeoutError')
    return {issue:'timeout',notice:name+'查询超时，请稍后重查。'};
  return {notice:name+'暂时无法核实，请在原站查看。'};
}
