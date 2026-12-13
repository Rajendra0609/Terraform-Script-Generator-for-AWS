-- Production template fixes for HTTPS, RDS safety, and EC2 launch configuration.

UPDATE templates
SET
  schema_def = '[{"id":"name","label":"Resource Name","type":"text","default":"my_alb","required":true},{"id":"alb_name","label":"ALB Name","type":"text","default":"my-app-alb","required":true},{"id":"internal","label":"Internal (private)","type":"select","options":["false","true"],"default":"false"},{"id":"target_port","label":"Target Port","type":"number","default":"80"},{"id":"target_protocol","label":"Target Protocol","type":"select","options":["HTTP","HTTPS"],"default":"HTTP"},{"id":"vpc_id","label":"VPC ID / Reference","type":"text","default":"aws_vpc.my_vpc.id","required":true},{"id":"subnet_ids","label":"Subnet IDs (comma-sep)","type":"text","default":"aws_subnet.public_a.id, aws_subnet.public_b.id"},{"id":"enable_deletion_protection","label":"Enable ALB Deletion Protection","type":"select","options":["true","false"],"default":"false"}]',
  template_body = $ALB$
resource "aws_lb" "{{name}}" {
  name                       = "{{alb_name}}"
  internal                   = {{internal}}
  load_balancer_type         = "application"
  subnets                    = [{{subnet_ids}}]
  enable_deletion_protection = {{enable_deletion_protection}}

  tags = {
    Name        = "{{alb_name}}"
    Environment = "{{environment}}"
    ManagedBy   = "Terraform"
  }
}

resource "aws_lb_target_group" "{{name}}" {
  name     = "{{alb_name}}-tg"
  port     = {{target_port}}
  protocol = "{{target_protocol}}"
  vpc_id   = {{vpc_id}}

  health_check {
    path                = "/health"
    healthy_threshold   = 2
    unhealthy_threshold = 2
  }
}

resource "aws_lb_listener" "{{name}}_http" {
  load_balancer_arn = aws_lb.{{name}}.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_lb_listener" "{{name}}_https" {
  load_balancer_arn = aws_lb.{{name}}.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.acm_certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.{{name}}.arn
  }
}
$ALB$
WHERE service_type = 'alb';

UPDATE templates
SET
  schema_def = '[{"id":"name","label":"Resource Name","type":"text","default":"my_rds","required":true},{"id":"identifier","label":"DB Identifier","type":"text","default":"mydb","required":true},{"id":"engine","label":"Engine","type":"select","options":["mysql","postgres","mariadb"],"default":"postgres"},{"id":"engine_version","label":"Engine Version","type":"text","default":"15.3"},{"id":"instance_class","label":"Instance Class","type":"select","options":["db.t3.micro","db.t3.small","db.t3.medium","db.t4g.micro","db.t4g.small","db.m5.large","db.m6g.large"],"default":"db.t3.micro"},{"id":"allocated_storage","label":"Allocated Storage (GB)","type":"number","default":"20"},{"id":"db_name","label":"Database Name","type":"text","default":"appdb"},{"id":"username","label":"Master Username","type":"text","default":"admin"},{"id":"db_subnet_group_name","label":"DB Subnet Group / Reference","type":"text","default":""},{"id":"vpc_security_group_ids","label":"Security Group IDs (comma-sep)","type":"text","default":""},{"id":"publicly_accessible","label":"Publicly Accessible","type":"select","options":["true","false"],"default":"false"},{"id":"multi_az","label":"Multi-AZ","type":"select","options":["false","true"],"default":"true"},{"id":"backup_retention","label":"Backup Retention (days)","type":"number","default":"7"},{"id":"skip_final_snapshot","label":"Skip Final Snapshot","type":"select","options":["true","false"],"default":"false"},{"id":"deletion_protection","label":"Deletion Protection","type":"select","options":["true","false"],"default":"true"},{"id":"storage_encrypted","label":"Storage Encrypted","type":"select","options":["true","false"],"default":"true"}]',
  template_body = $RDS$
resource "aws_db_instance" "{{name}}" {
  identifier        = "{{identifier}}"
  engine            = "{{engine}}"
  engine_version    = "{{engine_version}}"
  instance_class    = "{{instance_class}}"
  allocated_storage = {{allocated_storage}}

  db_name                = "{{db_name}}"
  username               = "{{username}}"
  password               = var.db_password
  db_subnet_group_name   = {{db_subnet_group_name}}
  vpc_security_group_ids = [{{vpc_security_group_ids}}]
  publicly_accessible    = {{publicly_accessible}}

  multi_az                = {{multi_az}}
  backup_retention_period = {{backup_retention}}
  skip_final_snapshot     = {{skip_final_snapshot}}
  deletion_protection     = {{deletion_protection}}
  storage_encrypted       = {{storage_encrypted}}

  tags = {
    Name      = "{{identifier}}"
    ManagedBy = "Terraform"
  }
}
$RDS$
,
  module_body = $RDS_MOD$
module "{{name}}" {
  source  = "terraform-aws-modules/rds/aws"
  version = "~> 6.0"

  identifier     = "{{identifier}}"
  engine         = "{{engine}}"
  engine_version = "{{engine_version}}"
  instance_class = "{{instance_class}}"

  allocated_storage = {{allocated_storage}}

  db_name  = "{{db_name}}"
  username = "{{username}}"
  port     = "5432"
  db_subnet_group_name   = {{db_subnet_group_name}}
  vpc_security_group_ids = [{{vpc_security_group_ids}}]
  publicly_accessible    = {{publicly_accessible}}

  multi_az                = {{multi_az}}
  backup_retention_period = {{backup_retention}}
  skip_final_snapshot     = {{skip_final_snapshot}}
  deletion_protection     = {{deletion_protection}}
  storage_encrypted       = {{storage_encrypted}}

  tags = {
    Name      = "{{identifier}}"
    ManagedBy = "Terraform"
  }
}
$RDS_MOD$
WHERE service_type = 'rds';

UPDATE templates
SET
  schema_def = '[{"id":"name","label":"Resource Name","type":"text","default":"my_ec2","required":true},{"id":"ami_id","label":"AMI ID","type":"text","default":"ami-0c55b159cbfafe1f0","required":true},{"id":"instance_type","label":"Instance Type","type":"select","options":["t2.micro","t2.small","t2.medium","t3.nano","t3.micro","t3.small","t3.medium","t3.large","t3.xlarge","m5.large","m5.xlarge","c5.large","c5.xlarge","r5.large"],"default":"t3.micro"},{"id":"key_name","label":"Key Pair Name","type":"text","default":"my-key-pair"},{"id":"subnet_id","label":"Subnet ID / Reference","type":"text","default":""},{"id":"vpc_security_group_ids","label":"Security Group IDs (comma-sep)","type":"text","default":""},{"id":"associate_public_ip","label":"Associate Public IP","type":"select","options":["true","false"],"default":"false"},{"id":"monitoring","label":"Detailed Monitoring","type":"select","options":["true","false"],"default":"true"},{"id":"user_data","label":"Boot Script","type":"text","default":"#!/bin/bash\\nset -euo pipefail\\nif command -v dnf >/dev/null 2>&1; then dnf install -y nginx; elif command -v yum >/dev/null 2>&1; then yum install -y nginx; else apt-get update -y && apt-get install -y nginx; fi\\nmkdir -p /usr/share/nginx/html\\nprintf \\"ok\\\\n\\" >/usr/share/nginx/html/health\\nsystemctl enable --now nginx || service nginx start"},{"id":"volume_size","label":"Root Volume Size (GB)","type":"number","default":"20"},{"id":"volume_type","label":"Volume Type","type":"select","options":["gp3","gp2","io1","io2"],"default":"gp3"}]',
  template_body = $EC2$
resource "aws_instance" "{{name}}" {
  ami                         = "{{ami_id}}"
  instance_type               = "{{instance_type}}"
  key_name                    = "{{key_name}}"
  subnet_id                   = {{subnet_id}}
  vpc_security_group_ids      = [{{vpc_security_group_ids}}]
  associate_public_ip_address = {{associate_public_ip}}
  monitoring                  = {{monitoring}}
  user_data                   = base64encode("{{user_data}}")

  metadata_options {
    http_tokens            = "required"
    http_endpoint          = "enabled"
    instance_metadata_tags = "enabled"
  }

  root_block_device {
    volume_size = {{volume_size}}
    volume_type = "{{volume_type}}"
    encrypted   = true
  }

  tags = {
    Name        = "{{name}}"
    Environment = "{{environment}}"
    ManagedBy   = "Terraform"
  }
}
$EC2$
WHERE service_type = 'ec2';

UPDATE templates
SET
  schema_def = '[{"id":"name","label":"Resource Name","type":"text","default":"my_lt","required":true},{"id":"lt_name","label":"Launch Template Name","type":"text","default":"my-launch-template","required":true},{"id":"ami_id","label":"AMI ID","type":"text","default":"ami-0c55b159cbfafe1f0","required":true},{"id":"instance_type","label":"Instance Type","type":"select","options":["t3.micro","t3.small","t3.medium","t3.large","m5.large","m5.xlarge","c5.large","c5.xlarge"],"default":"t3.micro"},{"id":"key_name","label":"Key Pair Name","type":"text","default":"my-key-pair"},{"id":"vpc_security_group_ids","label":"Security Group IDs (comma-sep)","type":"text","default":""},{"id":"iam_instance_profile","label":"IAM Instance Profile Name","type":"text","default":"app-instance-profile"},{"id":"user_data","label":"Boot script","type":"text","default":"#!/bin/bash\\nset -euo pipefail\\nif command -v dnf >/dev/null 2>&1; then dnf install -y nginx; elif command -v yum >/dev/null 2>&1; then yum install -y nginx; else apt-get update -y && apt-get install -y nginx; fi\\nmkdir -p /usr/share/nginx/html\\nprintf \\"ok\\\\n\\" >/usr/share/nginx/html/health\\nsystemctl enable --now nginx || service nginx start"},{"id":"volume_size","label":"Root Volume Size (GB)","type":"number","default":"20"},{"id":"ebs_optimized","label":"EBS Optimized","type":"select","options":["true","false"],"default":"true"}]',
  template_body = $LT$
resource "aws_launch_template" "{{name}}" {
  name                   = "{{lt_name}}"
  image_id               = "{{ami_id}}"
  instance_type          = "{{instance_type}}"
  key_name               = "{{key_name}}"
  ebs_optimized          = {{ebs_optimized}}
  vpc_security_group_ids = [{{vpc_security_group_ids}}]
  iam_instance_profile {
    name = "{{iam_instance_profile}}"
  }
  user_data = base64encode("{{user_data}}")

  network_interfaces {
    associate_public_ip_address = false
  }

  metadata_options {
    http_tokens            = "required"
    http_endpoint          = "enabled"
    instance_metadata_tags = "enabled"
  }

  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      volume_size           = {{volume_size}}
      volume_type           = "gp3"
      delete_on_termination = true
      encrypted             = true
    }
  }

  monitoring { enabled = true }

  tag_specifications {
    resource_type = "instance"
    tags = {
      Name      = "{{lt_name}}"
      ManagedBy = "Terraform"
    }
  }
}
$LT$
WHERE service_type = 'launch_template';

INSERT INTO schema_migrations (version, filename)
VALUES ('017', '017_production_template_fixes.sql')
ON CONFLICT (version) DO NOTHING;
