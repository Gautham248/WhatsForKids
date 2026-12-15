-- Up Migration
-- Plan 7.2: clicks from the same session on the same product within 10 seconds count once in the metrics (all rows are
-- kept). Clicks with no session (no cookie) are counted, and also reported on their own. Same columns as 0016 plus
-- clicks_without_session at the end.
CREATE VIEW redirect_counted AS
SELECT e.*
FROM redirect_event e
WHERE e.session_id IS NULL
   OR NOT EXISTS (
     SELECT 1 FROM redirect_event d
     WHERE d.session_id = e.session_id AND d.product_id = e.product_id
       AND d.at <= e.at AND d.at > e.at - interval '10 seconds'
       AND (d.at, d.id) < (e.at, e.id)
   );
CREATE INDEX redirect_by_session_product ON redirect_event (session_id, product_id, at);

DROP VIEW metrics_daily;
CREATE VIEW metrics_daily AS
WITH chats AS (
  SELECT app_today(started_at) AS day, count(*) AS n FROM chat WHERE turn_count >= 1 GROUP BY 1
), clicked AS (
  SELECT app_today(e.at) AS day, count(DISTINCT e.chat_id) AS chats_with_click, count(*) AS chat_clicks
  FROM redirect_counted e WHERE e.source = 'chat' AND e.chat_id IS NOT NULL GROUP BY 1
), sessionless AS (
  SELECT app_today(e.at) AS day, count(*) AS n FROM redirect_event e WHERE e.session_id IS NULL GROUP BY 1
), sales AS (
  SELECT sold_on AS day, count(*) AS n, sum(amount_paise) AS paise FROM brand_sales_report GROUP BY 1
)
SELECT d.day,
       c.n AS chats,
       k.chats_with_click,
       round(k.chats_with_click::numeric / NULLIF(c.n, 0), 4) AS click_share,
       round(k.chat_clicks::numeric / NULLIF(c.n, 0), 4)      AS clicks_per_chat,
       s.n AS sales,
       s.paise AS sales_paise,
       n.n AS clicks_without_session
FROM (SELECT day FROM chats UNION SELECT day FROM clicked UNION SELECT day FROM sales UNION SELECT day FROM sessionless) d
LEFT JOIN chats c USING (day) LEFT JOIN clicked k USING (day) LEFT JOIN sales s USING (day) LEFT JOIN sessionless n USING (day);

DROP VIEW metrics_product;
CREATE VIEW metrics_product AS
SELECT p.id AS product_id,
       COALESCE(c.clicks, 0) AS clicks,
       COALESCE(s.sales, 0)  AS sales,
       COALESCE(s.paise, 0)  AS sales_paise
FROM product p
LEFT JOIN (SELECT product_id, count(*) AS clicks FROM redirect_counted GROUP BY 1) c ON c.product_id = p.id
LEFT JOIN (SELECT product_id, count(*) AS sales, sum(amount_paise) AS paise FROM brand_sales_report GROUP BY 1) s ON s.product_id = p.id;

-- Down Migration
DROP VIEW metrics_product;
DROP VIEW metrics_daily;
CREATE VIEW metrics_daily AS
WITH chats AS (
  SELECT app_today(started_at) AS day, count(*) AS n FROM chat WHERE turn_count >= 1 GROUP BY 1
), clicked AS (
  SELECT app_today(e.at) AS day, count(DISTINCT e.chat_id) AS chats_with_click, count(*) AS chat_clicks
  FROM redirect_event e WHERE e.source = 'chat' AND e.chat_id IS NOT NULL GROUP BY 1
), sales AS (
  SELECT sold_on AS day, count(*) AS n, sum(amount_paise) AS paise FROM brand_sales_report GROUP BY 1
)
SELECT d.day,
       c.n AS chats,
       k.chats_with_click,
       round(k.chats_with_click::numeric / NULLIF(c.n, 0), 4) AS click_share,
       round(k.chat_clicks::numeric / NULLIF(c.n, 0), 4)      AS clicks_per_chat,
       s.n AS sales,
       s.paise AS sales_paise
FROM (SELECT day FROM chats UNION SELECT day FROM clicked UNION SELECT day FROM sales) d
LEFT JOIN chats c USING (day) LEFT JOIN clicked k USING (day) LEFT JOIN sales s USING (day);
CREATE VIEW metrics_product AS
SELECT p.id AS product_id,
       COALESCE(c.clicks, 0) AS clicks,
       COALESCE(s.sales, 0)  AS sales,
       COALESCE(s.paise, 0)  AS sales_paise
FROM product p
LEFT JOIN (SELECT product_id, count(*) AS clicks FROM redirect_event GROUP BY 1) c ON c.product_id = p.id
LEFT JOIN (SELECT product_id, count(*) AS sales, sum(amount_paise) AS paise FROM brand_sales_report GROUP BY 1) s ON s.product_id = p.id;
DROP INDEX redirect_by_session_product;
DROP VIEW redirect_counted;
