import {uiText} from './language';
import {Component,type ReactNode} from 'react';
/** Isolate a missing lazy chunk or engine failure from the rest of Magic Space. */
export class OfficeBoundary extends Component<{children:ReactNode;onFailure?:()=>void},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(){this.props.onFailure?.();}
  render(){return this.state.failed?<p className="office-content-error" role="alert">{uiText('Office 编辑器未能继续运行。原文件和已保存版本仍保留；尚未保存的修改可能无法恢复。请返回页面查看，恢复连接后重新打开。')}</p>:this.props.children;}
}
