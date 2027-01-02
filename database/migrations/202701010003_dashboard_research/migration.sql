-- Daily scheduled runs retain their unique workspace/rule/day constraint.
-- One-off runs have a NULL rule and carry an immutable search request.
ALTER TABLE runs MODIFY ruleId CHAR(36) NULL, ADD COLUMN discovery JSON NULL;
ALTER TABLE workspaces ADD COLUMN autoResearch BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE enquiries
  ADD COLUMN researchHost VARCHAR(255) NULL,
  ADD COLUMN researchStatus VARCHAR(24) NOT NULL DEFAULT 'off',
  ADD COLUMN researchData JSON NULL,
  ADD COLUMN researchUntil DATETIME(3) NULL,
  ADD COLUMN researchLease CHAR(36) NULL,
  ADD COLUMN researchTries INT NOT NULL DEFAULT 0,
  ADD INDEX research_queue (w,researchStatus,researchUntil);
