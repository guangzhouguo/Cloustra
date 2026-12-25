/** IDs identify managed records or server-discovered references; paths are display-only provenance. */
export interface FileLibraryItem {
  id:string; name:string; kind:string; origin:'saved'|'agent'; threadId:string;
  sourcePath:string; available:boolean; updatedAt?:string; size?:number;
  /** Registered application provenance; extension associations are derived by the catalogue. */
  apps?:string[];
  /** Explicit assistant delivery in this session. Absence means unconfirmed. */
  delivered?:boolean;
}
export interface FileLibraryPage {items:FileLibraryItem[];total:number;nextOffset:number|null;discoveryAvailable:boolean}
