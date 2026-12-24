import { describe } from 'vitest';
import { checkFuzz } from './fuzzcheck';
describe('hostile recipes, careless hands', () => checkFuzz(16, 31));
