ALTER TABLE forgia_company_photo RENAME TO forgia_organization_photo;
CREATE VIEW forgia_company_photo AS SELECT * FROM forgia_organization_photo;
