// npm -w backend run sales:import -- --file sales.csv --by <your email>   (plan 8.5, 8.6)
// Header: date,brand_id,product_id,order_ref,amount_inr. product_id is our product id or the product's source_url
// (decision Q5), matched exactly; an unknown one is reported with its line number and nothing is written.
import { runImportCli } from './import-cli';

void runImportCli('sales');
