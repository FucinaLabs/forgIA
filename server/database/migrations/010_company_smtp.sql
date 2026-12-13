CREATE TABLE forgia_smtp_settings (
 id integer PRIMARY KEY CHECK(id=1),
 enabled boolean NOT NULL DEFAULT false,
 host text NOT NULL DEFAULT '',
 port integer NOT NULL DEFAULT 587 CHECK(port BETWEEN 1 AND 65535),
 secure boolean NOT NULL DEFAULT false,
 username text NOT NULL DEFAULT '',
 sender text NOT NULL DEFAULT '',
 password_encrypted bytea,
 revision integer NOT NULL DEFAULT 0
);
INSERT INTO forgia_smtp_settings(id) VALUES(1);
