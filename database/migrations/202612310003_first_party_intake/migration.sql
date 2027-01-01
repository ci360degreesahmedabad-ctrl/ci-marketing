CREATE TABLE intake_bindings (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  connector VARCHAR(40) NOT NULL DEFAULT 'first_party_form',
  formId VARCHAR(100) NOT NULL,
  label VARCHAR(130) NOT NULL,
  secretHash CHAR(64) NOT NULL UNIQUE,
  defaultRepId CHAR(36) NULL,
  active BOOLEAN NOT NULL DEFAULT 1,
  UNIQUE(w, connector, formId),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, defaultRepId) REFERENCES reps(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE intake_events (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  connector VARCHAR(40) NOT NULL,
  formId VARCHAR(100) NOT NULL,
  eventId VARCHAR(160) NOT NULL,
  payloadHash CHAR(64) NOT NULL,
  occurredAt DATETIME(3) NOT NULL,
  enquiryId CHAR(36) NULL,
  status VARCHAR(25) NOT NULL DEFAULT 'accepted',
  UNIQUE(w, connector, eventId),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE enquiries (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  connector VARCHAR(40) NOT NULL,
  formId VARCHAR(100) NOT NULL,
  eventId VARCHAR(160) NOT NULL,
  occurredAt DATETIME(3) NOT NULL,
  contactId CHAR(36) NULL,
  contactName VARCHAR(130) NOT NULL DEFAULT '',
  contactEmail VARCHAR(254) NOT NULL DEFAULT '',
  contactPhone VARCHAR(50) NOT NULL DEFAULT '',
  companyName VARCHAR(130) NOT NULL DEFAULT '',
  service VARCHAR(100) NOT NULL,
  purpose VARCHAR(80) NOT NULL,
  marketingOptIn BOOLEAN NOT NULL DEFAULT 0,
  permissionStatus VARCHAR(30) NOT NULL DEFAULT 'reply_only',
  consentEvidence TEXT NOT NULL,
  repId CHAR(36) NULL,
  queueStatus VARCHAR(30) NOT NULL DEFAULT 'assigned',
  nextAction VARCHAR(160) NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'open',
  UNIQUE(w, connector, eventId),
  INDEX(w, occurredAt),
  INDEX(w, repId),
  INDEX(w, contactId),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, repId) REFERENCES reps(w, id),
  FOREIGN KEY (w, contactId) REFERENCES contacts(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE intake_outbox (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  enquiryId CHAR(36) NOT NULL,
  kind VARCHAR(40) NOT NULL,
  promotional BOOLEAN NOT NULL DEFAULT 0,
  status VARCHAR(25) NOT NULL DEFAULT 'queued',
  attempts INT NOT NULL DEFAULT 0,
  leaseUntil DATETIME(3) NULL,
  lastError VARCHAR(200) NULL,
  UNIQUE(w, enquiryId, kind),
  INDEX(w, status, leaseUntil),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, enquiryId) REFERENCES enquiries(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE intake_quarantine (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  connector VARCHAR(40) NOT NULL,
  formId VARCHAR(100) NOT NULL,
  eventId VARCHAR(160) NOT NULL,
  payloadHash CHAR(64) NOT NULL,
  reason VARCHAR(160) NOT NULL,
  summary TEXT NOT NULL,
  INDEX(w, connector, eventId),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE enquiry_history (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  enquiryId CHAR(36) NOT NULL,
  eventType VARCHAR(40) NOT NULL,
  detail VARCHAR(250) NOT NULL,
  actorId CHAR(36) NULL,
  INDEX(w, enquiryId, created),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, enquiryId) REFERENCES enquiries(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
