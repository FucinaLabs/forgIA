-- Company scope. Existing systems, associations and encrypted keys are unchanged.
ALTER TABLE forgia_ticketing_system DROP CONSTRAINT forgia_ticketing_system_provider_check;
ALTER TABLE forgia_ticketing_system ADD CONSTRAINT forgia_ticketing_system_provider_check CHECK(provider IN ('redmine','gitlab','github'));
