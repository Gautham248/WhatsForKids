-- Up Migration
-- The three success numbers (plan section 7.3): click share, clicks per chat, brand-reported sales. Days are IST.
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

-- Daily counts kept after session, chat and device-day rows are deleted (retention.purge). No ids of any kind.
-- The turn counters are incremented by the turn handler in the same transaction as the turn.
CREATE TABLE metrics_daily_rollup (
  day              date PRIMARY KEY,
  chats            integer NOT NULL DEFAULT 0,
  chats_with_click integer NOT NULL DEFAULT 0,
  chat_clicks      integer NOT NULL DEFAULT 0,
  turns_rules      integer NOT NULL DEFAULT 0,
  turns_model      integer NOT NULL DEFAULT 0,
  turns_zero_slot  integer NOT NULL DEFAULT 0,
  turns_no_match   integer NOT NULL DEFAULT 0,
  model_failures   integer NOT NULL DEFAULT 0
);

-- Down Migration
DROP TABLE metrics_daily_rollup;
DROP VIEW metrics_product;
DROP VIEW metrics_daily;
