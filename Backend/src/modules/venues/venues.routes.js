import {
  createVenueBody,
  listVenuesQuery,
  updateVenueBody,
  venueIdParams,
} from './venues.schemas.js';

export const venuesRouteDefinitions = Object.freeze([
  {
    method: 'post',
    path: '/venues',
    auth: 'bearer',
    permission: 'venues:manage',
    noStore: true,
    bodySchema: createVenueBody,
    handler: ({ venuesController }) => venuesController.create,
  },
  {
    method: 'get',
    path: '/venues',
    auth: 'bearer',
    permission: 'venues:view',
    noStore: true,
    venueScoped: true,
    querySchema: listVenuesQuery,
    handler: ({ venuesController }) => venuesController.list,
  },
  {
    method: 'get',
    path: '/venues/:venueId',
    auth: 'bearer',
    permission: 'venues:view',
    noStore: true,
    venueScoped: true,
    paramsSchema: venueIdParams,
    handler: ({ venuesController }) => venuesController.get,
  },
  {
    method: 'patch',
    path: '/venues/:venueId',
    auth: 'bearer',
    permission: 'venues:manage',
    noStore: true,
    venueScoped: true,
    paramsSchema: venueIdParams,
    bodySchema: updateVenueBody,
    handler: ({ venuesController }) => venuesController.update,
  },
]);
