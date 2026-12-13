CREATE TABLE forgia_ticketing_policy (
 provider text PRIMARY KEY, status_names jsonb NOT NULL DEFAULT '[]', revision integer NOT NULL DEFAULT 0
);
INSERT INTO forgia_ticketing_policy(provider) VALUES('redmine');
