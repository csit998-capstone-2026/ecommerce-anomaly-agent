import {test} from 'node:test';
import {checkCatalogue} from '../scripts/check-public-versions.ts';

test('R37: the published allowlist exactly matches 60 reconstructed public snapshots',checkCatalogue);
