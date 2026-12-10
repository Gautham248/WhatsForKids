// npm -w backend run csv:import -- --file products.csv --by <your email>   (plan 8.6)
import { runImportCli } from './import-cli';

void runImportCli('products');
