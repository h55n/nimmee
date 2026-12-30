CREATE SCHEMA fixture_access;
CREATE TABLE fixture_access.member(
  workspace uuid, subject uuid, revision bigint NOT NULL, enabled boolean NOT NULL,
  PRIMARY KEY(workspace,subject));
CREATE TABLE fixture_access.device(
  workspace uuid, subject uuid, device integer, revision bigint NOT NULL, active boolean NOT NULL,
  PRIMARY KEY(workspace,subject,device),
  FOREIGN KEY(workspace,subject) REFERENCES fixture_access.member);
CREATE ROLE fixture_access_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA fixture_access TO fixture_access_reader;
GRANT SELECT ON fixture_access.member,fixture_access.device TO fixture_access_reader;
