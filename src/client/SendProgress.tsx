import {uiText} from './language';
import './send-progress.css';

/** Keep network observation separate from the message's visible content. */
export function SendProgress({label='正在同步'}:{label?:string}) {
  return <span className="send-progress" role="status" aria-label={uiText(label)}><span aria-hidden="true"/></span>;
}
