ALTER TABLE facts
  ADD COLUMN confidence INT NOT NULL DEFAULT 80,
  ADD COLUMN manualOverride BOOLEAN NOT NULL DEFAULT 0;

ALTER TABLE evidence
  ADD COLUMN observedAt DATETIME(3) NULL;

ALTER TABLE candidates
  ADD COLUMN sourceUrl VARCHAR(500) NULL,
  ADD COLUMN observedAt DATETIME(3) NULL,
  ADD COLUMN identityConflict BOOLEAN NOT NULL DEFAULT 0,
  ADD COLUMN competingCompanyId CHAR(36) NULL,
  ADD COLUMN reviewRequired BOOLEAN NOT NULL DEFAULT 0;

CREATE TABLE candidate_sources (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  candidateId CHAR(36) NULL,
  companyId CHAR(36) NULL,
  url VARCHAR(500) NOT NULL,
  observedAt DATETIME(3) NOT NULL,
  runId CHAR(36) NULL,
  INDEX(w, candidateId),
  INDEX(w, companyId),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, candidateId) REFERENCES candidates(w, id),
  FOREIGN KEY (w, companyId) REFERENCES companies(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE enquiries
  ADD COLUMN qualificationScore INT NULL,
  ADD COLUMN qualificationSummary VARCHAR(250) NULL;
