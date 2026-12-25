import {errorText} from '../api';
import {useSharedWorkspaceDirectory} from '../workspace-directory-client';

export function useTownDirectory(active:boolean,ready:boolean){
 const shared=useSharedWorkspaceDirectory(active&&ready);
 return {directory:shared.directory,error:shared.error?errorText(shared.error):'',loading:shared.loading,
  refresh:()=>shared.reader.refresh(),accept:shared.reader.acceptCreated.bind(shared.reader)};
}
