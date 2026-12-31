ALTER TABLE members MODIFY role ENUM('owner','editor','member','revoked') NOT NULL;
-- Holds finished sources of an unfinished run so a retry does not pay for them again.
ALTER TABLE jobs ADD COLUMN results JSON NULL;
