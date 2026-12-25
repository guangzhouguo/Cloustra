import {collectionFilters,collectionRequest,collectionOrganize} from '../collections.js';
import {PERSONAL_CONTRACTS} from './personal.js';
import {contract} from './contracts.js';
import {itineraryRequest,tripDeviceRequest} from '../itinerary.js';
import {travelRequest} from '../trip-services.js';
import {assistantRequest} from '../trip-history.js';

export const ITINERARY_CONTRACTS=[
  ...PERSONAL_CONTRACTS,
  contract('collections.list','GET','/api/collections',{query:collectionFilters}),
  contract('collections.change','POST','/api/collections',{body:collectionRequest,bodyLimit:262144,mutation:'idempotent',receiptOwner:'domain'}),
  contract('collections.device','POST','/api/collections/device',{body:tripDeviceRequest,bodyLimit:512,mutation:'receipt',receiptOwner:'domain'}),
  contract('collections.assist','POST','/api/collections/assistant',{body:collectionOrganize,bodyLimit:4096,mutation:'receipt',receiptOwner:'domain',timeoutMs:105000}),
  contract('itinerary.list','GET','/api/itinerary'),
  contract('itinerary.device','POST','/api/itinerary/device',{body:tripDeviceRequest,bodyLimit:512,mutation:'receipt',receiptOwner:'domain'}),
  contract('itinerary.services','POST','/api/itinerary/services',{body:travelRequest,bodyLimit:24576,mutation:'read',timeoutMs:25000}),
  contract('itinerary.assist','POST','/api/itinerary/assistant',{body:assistantRequest,bodyLimit:24576,mutation:'receipt',receiptOwner:'domain',timeoutMs:105000}),
  contract('itinerary.change','POST','/api/itinerary',{body:itineraryRequest,bodyLimit:262144,mutation:'idempotent',receiptOwner:'domain'}),
];
