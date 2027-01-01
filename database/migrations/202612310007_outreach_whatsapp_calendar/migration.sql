ALTER TABLE campaigns
  MODIFY COLUMN channel ENUM('email','linkedin','whatsapp') NOT NULL;

CREATE TABLE draft_versions (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  campaignId CHAR(36) NOT NULL,
  versionNo INT NOT NULL,
  stepsJson TEXT NOT NULL,
  editorId CHAR(36) NULL,
  INDEX(w, campaignId, versionNo),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, campaignId) REFERENCES campaigns(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE appointments (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  bookingId VARCHAR(120) NOT NULL,
  contactId CHAR(36) NOT NULL,
  companyId CHAR(36) NULL,
  title VARCHAR(180) NOT NULL,
  scheduledAt DATETIME(3) NOT NULL,
  zone VARCHAR(80) NOT NULL DEFAULT 'UTC',
  status VARCHAR(25) NOT NULL DEFAULT 'scheduled',
  rescheduleCount INT NOT NULL DEFAULT 0,
  UNIQUE(w, bookingId),
  INDEX(w, contactId),
  INDEX(w, scheduledAt),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, contactId) REFERENCES contacts(w, id),
  FOREIGN KEY (w, companyId) REFERENCES companies(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
