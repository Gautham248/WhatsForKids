-- Up Migration
-- Exactly the vocabulary in packages/core/src/types.ts (schema.sql section 11). No new values.
INSERT INTO age_band (slug, label, min_months, max_months, sort) VALUES
  ('0-2',  '0-2 years',   0,   35,  1),
  ('3-5',  '3-5 years',   36,  71,  2),
  ('6-8',  '6-8 years',   72,  107, 3),
  ('9-12', '9-12 years',  108, 155, 4),
  ('13+',  '13-14 years', 156, 179, 5);

INSERT INTO budget_cap (cap_inr, label) VALUES
  (500, 'Up to Rs 500'), (1000, 'Up to Rs 1,000'), (2000, 'Up to Rs 2,000'), (5000, 'Up to Rs 5,000');

INSERT INTO category (slug, name, synonyms) VALUES
  ('building', 'Building & blocks', '{block,building,lego,stacker,stacking,construction,tiles,magnetic}'),
  ('pretend',  'Pretend play',      '{pretend,kitchen,"role play",roleplay,"dress up",dollhouse,tent}'),
  ('art',      'Art & craft',       '{art,craft,paint,painting,watercolour,watercolor,clay,drawing,colouring,coloring}'),
  ('books',    'Books',             '{book,"story book",storybook,reading,"picture book",atlas}'),
  ('outdoor',  'Outdoor',           '{outdoor,outside,garden,bike,kite,park,bug}'),
  ('puzzles',  'Puzzles & games',   '{puzzle,"board game",game,jigsaw}'),
  ('music',    'Music',             '{music,drum,piano,instrument,kalimba,xylophone,musical}'),
  ('stem',     'Science & STEM',    '{science,stem,experiment,robot,gear,lab,engineering}'),
  ('soft',     'Soft toys',         '{plush,"soft toy",teddy,stuffed,cuddly,stuffie}'),
  ('sensory',  'Sensory',           '{sensory,texture,textured,calming,fidget}');

INSERT INTO interest_tag (slug, name, synonyms) VALUES
  ('dinosaurs', 'Dinosaurs',     '{dino,dinosaur,t-rex,trex}'),
  ('animals',   'Animals',       '{animal,elephant,dog,cat,farm,zoo,puppy}'),
  ('music',     'Music',         '{music,song,sing,drum,piano}'),
  ('art',       'Art',           '{art,paint,draw,craft,clay,colour}'),
  ('building',  'Building',      '{build,blocks,lego,construct}'),
  ('vehicles',  'Vehicles',      '{vehicle,car,truck,train,bus,plane,bike}'),
  ('space',     'Space',         '{space,rocket,planet,astronaut,star,moon}'),
  ('nature',    'Nature',        '{nature,bug,insect,plant,flower,garden,outdoor}'),
  ('stories',   'Stories',       '{story,stories,book,mystery,detective}'),
  ('pretend',   'Pretend play',  '{pretend,kitchen,"role play",shop,fairy}');

INSERT INTO occasion (slug, name, synonyms) VALUES
  ('birthday',    'Birthday',    '{birthday,bday,"turning"}'),
  ('festival',    'Festival',    '{festival,diwali,eid,christmas,rakhi}'),
  ('return_gift', 'Return gift', '{"return gift","return gifts","party favour"}');

-- Down Migration
DELETE FROM occasion     WHERE slug IN ('birthday','festival','return_gift');
DELETE FROM interest_tag WHERE slug IN ('dinosaurs','animals','music','art','building','vehicles','space','nature','stories','pretend');
DELETE FROM category     WHERE slug IN ('building','pretend','art','books','outdoor','puzzles','music','stem','soft','sensory');
DELETE FROM budget_cap   WHERE cap_inr IN (500,1000,2000,5000);
DELETE FROM age_band     WHERE slug IN ('0-2','3-5','6-8','9-12','13+');
