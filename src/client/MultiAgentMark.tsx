import mark from './multi-agent-mark.svg';

export function MultiAgentMark({ size = 32 }: { size?: number }) {
  return <img src={mark} width={size} height={size} alt="" aria-hidden="true" draggable={false} style={{ display:'block', flexShrink:0 }}/>;
}
