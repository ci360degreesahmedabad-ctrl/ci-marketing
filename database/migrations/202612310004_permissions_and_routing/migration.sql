CREATE TABLE consent_history (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  subjectDigest CHAR(64) NOT NULL,
  contactId CHAR(36) NULL,
  enquiryId CHAR(36) NULL,
  channel VARCHAR(30) NOT NULL,
  purpose VARCHAR(80) NOT NULL,
  status VARCHAR(25) NOT NULL,
  source VARCHAR(80) NOT NULL,
  evidence TEXT NOT NULL,
  INDEX(w, subjectDigest, channel, created),
  INDEX(w, enquiryId),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE routing_rules (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  zone VARCHAR(80) NOT NULL DEFAULT 'UTC',
  workStart CHAR(5) NOT NULL DEFAULT '09:00',
  workEnd CHAR(5) NOT NULL DEFAULT '18:00',
  workDays VARCHAR(20) NOT NULL DEFAULT '1,2,3,4,5',
  slaMinutes INT NOT NULL DEFAULT 60,
  repCapacity INT NOT NULL DEFAULT 5,
  fallbackQueueName VARCHAR(100) NOT NULL DEFAULT 'Unassigned Fallback Queue',
  UNIQUE(w),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE enquiries
  ADD COLUMN responseDueAt DATETIME(3) NULL,
  ADD COLUMN escalatedAt DATETIME(3) NULL,
  ADD COLUMN declinedReason VARCHAR(160) NULL,
  ADD INDEX idx_enquiries_sla (w, status, responseDueAt, escalatedAt);

CREATE TABLE enquiry_escalations (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  enquiryId CHAR(36) NOT NULL,
  deadlineAt DATETIME(3) NOT NULL,
  reason VARCHAR(160) NOT NULL,
  UNIQUE(w, enquiryId, deadlineAt),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, enquiryId) REFERENCES enquiries(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
