type SpaceDesktop={version:number;open:(invitation?:string)=>Promise<unknown>;share?:(card:string)=>Promise<unknown>};
export function spaceDesktop(){return (window as unknown as {cloustraSpaces?:SpaceDesktop}).cloustraSpaces;}
