ALTER TABLE wallet.transactions ADD COLUMN category_origin text
  CHECK (category_origin IN ('manual','rule','history','bank','default'));
