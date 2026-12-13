-- Cross-service production policies for TFGen AWS templates.
-- The policy catalog is consumed by the backend template API and frontend HCL
-- renderer; it provides consistent defaults across every AWS service template.

CREATE TABLE IF NOT EXISTS aws_template_policies (
  service_type VARCHAR(100) PRIMARY KEY,
  policy       JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at   TIMESTAMP NOT NULL DEFAULT NOW()
);

INSERT INTO aws_template_policies (service_type, policy)
VALUES
  ('*', '{"tags_required":true,"encrypted":true}'::jsonb),
  ('category:Compute', '{"monitoring":true,"encrypted":true}'::jsonb),
  ('category:Networking', '{"encrypted":true,"logging":true}'::jsonb),
  ('category:Database', '{"encrypted":true,"multi_az":true,"publicly_accessible":false,"deletion_protection":true,"backup_retention":7}'::jsonb),
  ('category:Storage', '{"encrypted":true,"versioning":true,"public_access":false,"lifecycle":true}'::jsonb),
  ('category:IAM & Security', '{"rotation":true,"logging":true,"least_privilege":true}'::jsonb),
  ('category:Monitoring', '{"logging":true,"retention_days":30,"encrypted":true}'::jsonb),
  ('category:Containers', '{"private_network":true,"encrypted":true,"container_insights":true,"endpoint_private":true}'::jsonb),
  ('category:CI/CD', '{"logging":true,"encrypted":true}'::jsonb),
  ('category:Admin & Ops', '{"logging":true,"encrypted":true,"multi_region":true}'::jsonb),
  ('category:Analytics', '{"encrypted":true,"logging":true}'::jsonb),
  ('category:App Integration', '{"encrypted":true,"logging":true,"dlq":true}'::jsonb),
  ('category:Machine Learning', '{"encrypted":true,"logging":true,"private_network":true}'::jsonb),
  ('ec2', '{"associate_public_ip_address":false,"http_tokens":"required","monitoring":true,"encrypted":true,"user_data":true}'::jsonb),
  ('launch_template', '{"associate_public_ip_address":false,"http_tokens":"required","monitoring":true,"encrypted":true,"user_data":true}'::jsonb),
  ('auto_scaling_group', '{"associate_public_ip_address":false,"http_tokens":"required","monitoring":true,"encrypted":true,"health_check":"ELB"}'::jsonb),
  ('alb', '{"https_port":443,"http_redirect":true,"deletion_protection":true,"access_logs":true}'::jsonb),
  ('lambda', '{"reserved_concurrency":true,"xray_tracing":true,"dlq":true,"encrypted":true}'::jsonb),
  ('s3', '{"encrypted":true,"versioning":true,"public_access":false,"lifecycle":true,"tls_only":true,"logging":true}'::jsonb),
  ('ebs_volume', '{"encrypted":true,"multi_attach":false}'::jsonb),
  ('efs', '{"encrypted":true,"transition_to_ia":true,"throughput_mode":"elastic"}'::jsonb),
  ('rds', '{"encrypted":true,"publicly_accessible":false,"multi_az":true,"deletion_protection":true,"backup_retention":7,"copy_tags_to_snapshot":true}'::jsonb),
  ('aurora_cluster', '{"encrypted":true,"publicly_accessible":false,"deletion_protection":true,"backup_retention":7}'::jsonb),
  ('dynamodb', '{"encrypted":true,"pitr":true,"deletion_protection":true}'::jsonb),
  ('elasticache', '{"encrypted_at_rest":true,"encrypted_in_transit":true,"multi_node":true,"automatic_failover":true}'::jsonb),
  ('kms_key', '{"rotation":true}'::jsonb),
  ('secrets_manager', '{"recovery_window":7,"replication":true}'::jsonb),
  ('cloudwatch_log_group', '{"retention_days":30,"encrypted":true}'::jsonb),
  ('sns_topic', '{"encrypted":true,"delivery_policy":true}'::jsonb),
  ('sqs_queue', '{"encrypted":true,"dlq":true}'::jsonb),
  ('eks', '{"endpoint_private":true,"secrets_encryption":true,"logging":true,"control_plane_logs":true}'::jsonb),
  ('ecs_cluster', '{"container_insights":true,"encrypted":true}'::jsonb),
  ('ecr_repository', '{"image_scanning":true,"immutable":true,"encryption":"AES256"}'::jsonb),
  ('cloudtrail', '{"log_validation":true,"multi_region":true,"global_events":true,"encrypted":true}'::jsonb),
  ('guardduty', '{"enabled":true,"finding_publishing_frequency":"FIFTEEN_MINUTES"}'::jsonb),
  ('security_hub', '{"enabled":true}'::jsonb),
  ('inspector2', '{"enabled":true}'::jsonb),
  ('macie', '{"enabled":true}'::jsonb),
  ('config_rule', '{"enabled":true,"recording":true}'::jsonb),
  ('waf', '{"logging":true,"rule_group":true}'::jsonb),
  ('cloudfront', '{"tls":"TLSv1.2_2021","origin_access_control":true,"waf":true}'::jsonb),
  ('route53_zone', '{"dnssec":true,"query_logging":true}'::jsonb),
  ('vpc', '{"dns_hostnames":true,"dns_support":true,"flow_logs":true}'::jsonb),
  ('subnet', '{"public_ip":"false"}'::jsonb),
  ('security_group', '{"open_ingress_sensitive_ports":false,"egress":"least_privilege"}'::jsonb),
  ('efs', '{"encrypted":true,"transition_to_ia":true}'::jsonb),
  ('fsx', '{"encrypted":true,"copy_tags":true}'::jsonb),
  ('db_subnet_group', '{"private_subnets":true,"two_az":true}'::jsonb),
  ('api_gateway', '{"tls":true,"logging":true,"throttling":true,"access_logs":true}'::jsonb),
  ('api_gateway_v2', '{"tls":true,"logging":true,"throttling":true}'::jsonb),
  ('sagemaker_domain', '{"kms_encryption":true,"auth_mode":"IAM","private_network":true}'::jsonb)
ON CONFLICT (service_type) DO UPDATE
SET policy = EXCLUDED.policy,
    updated_at = NOW();

INSERT INTO schema_migrations (version, filename)
VALUES ('018', '018_all_aws_template_policies.sql')
ON CONFLICT (version) DO NOTHING;
