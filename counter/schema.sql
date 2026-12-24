-- One row for each day and outcome: how many checks finished that way.
CREATE TABLE tally (day TEXT NOT NULL, outcome TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, outcome));
