-- Sign-up is email + password only. Date of birth and country are collected later
-- (before any real-money deposit), so they are no longer required at registration.
ALTER TABLE accounts ALTER COLUMN date_of_birth DROP NOT NULL;
ALTER TABLE accounts ALTER COLUMN country DROP NOT NULL;
