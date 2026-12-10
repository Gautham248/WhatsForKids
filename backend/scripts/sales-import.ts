// npm -w backend run sales:import -- --file sales.csv --by <your email>   (plan 8.5, 8.6)
import { runImportCli } from './import-cli';

void runImportCli('sales');
