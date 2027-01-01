// The cassette coverage test at 1280x800, and the list of checks that ask a model (cassette-coverage.ts).

import { cassetteCoverage } from "./cassette-coverage.ts";

cassetteCoverage({ width: 1280, height: 800 }, { checksList: true });
