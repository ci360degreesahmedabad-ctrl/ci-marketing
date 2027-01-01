CREATE TABLE report_snapshots (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  periodStart DATE NOT NULL,
  periodEnd DATE NOT NULL,
  attributionRule VARCHAR(40) NOT NULL DEFAULT 'first_touch',
  status VARCHAR(25) NOT NULL DEFAULT 'frozen',
  summaryJson TEXT NOT NULL,
  approvedBy CHAR(36) NULL,
  approvedAt DATETIME(3) NULL,
  UNIQUE(w, periodStart, periodEnd, attributionRule),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE payment_receipts (
  w CHAR(36) NOT NULL,
  id CHAR(36) NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1,
  invoiceId CHAR(36) NOT NULL,
  receiptKey VARCHAR(160) NOT NULL,
  amount DECIMAL(16,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  receivedAt DATETIME(3) NOT NULL,
  UNIQUE(w, receiptKey),
  INDEX(w, invoiceId),
  PRIMARY KEY(w, id),
  FOREIGN KEY (w) REFERENCES workspaces(id),
  FOREIGN KEY (w, invoiceId) REFERENCES draft_invoices(w, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
