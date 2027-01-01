CREATE TABLE connector_accounts (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  connector VARCHAR(40) NOT NULL,
  label VARCHAR(130) NOT NULL,
  secretHash CHAR(64) NOT NULL UNIQUE,
  status VARCHAR(25) NOT NULL DEFAULT 'active',
  healthMessage VARCHAR(200) NOT NULL DEFAULT 'Healthy',
  lastCursor VARCHAR(160) NULL,
  lastSyncAt DATETIME(3) NULL,
  lastErrorAt DATETIME(3) NULL,
  UNIQUE(w, connector),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE connector_form_maps (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  connector VARCHAR(40) NOT NULL,
  externalFormId VARCHAR(120) NOT NULL,
  service VARCHAR(100) NOT NULL,
  purpose VARCHAR(80) NOT NULL DEFAULT 'respond_to_quote',
  defaultRepId CHAR(36) NULL,
  active BOOLEAN NOT NULL DEFAULT 1,
  UNIQUE(w, connector, externalFormId),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, defaultRepId) REFERENCES reps(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE enquiries
  ADD COLUMN sourceTag VARCHAR(120) NULL,
  ADD COLUMN utmSource VARCHAR(80) NULL,
  ADD COLUMN utmMedium VARCHAR(80) NULL,
  ADD COLUMN utmCampaign VARCHAR(120) NULL;
