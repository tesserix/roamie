import { expect, test } from '@jest/globals';
import { endpointOf } from '../analytics';

test('endpoint names drop record identifiers and queries', () => {
  expect(endpointOf('/v1/trips/plan')).toBe('/v1/trips/plan');
  expect(endpointOf('/v1/trips/abc%20123/profile')).toBe('/v1/trips/:id/profile');
  expect(endpointOf('/v1/groups/g-1/commands')).toBe('/v1/groups/:id/commands');
  expect(endpointOf('/v1/groups?after=xyz')).toBe('/v1/groups');
  expect(endpointOf('/v1/fx?base=INR')).toBe('/v1/fx');
});
