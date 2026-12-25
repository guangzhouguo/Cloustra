import {domainRouter} from '../remote/domain.js';
import {DOCUMENTS_CONTRACTS} from '../../shared/remote/documents.js';
import {createDocumentHandlers,type UwDocumentRouteOptions} from '../remote/documents.js';
export type {UwDocumentRouteOptions} from '../remote/documents.js';
export function uwDocumentRoutes(options:UwDocumentRouteOptions){return domainRouter(createDocumentHandlers(options),DOCUMENTS_CONTRACTS,'/api/uw');}
