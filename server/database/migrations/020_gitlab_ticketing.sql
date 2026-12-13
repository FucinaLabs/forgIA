-- Company scope. Extend the provider constraint without altering existing systems or keys.
ALTER TABLE forgia_ticketing_system DROP CONSTRAINT forgia_ticketing_system_provider_check;
ALTER TABLE forgia_ticketing_system ADD CONSTRAINT forgia_ticketing_system_provider_check CHECK(provider IN ('redmine','gitlab'));
