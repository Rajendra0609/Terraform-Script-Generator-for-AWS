'use strict';

const path = require('path');
const { parseHclSources } = require(path.join(__dirname, '../../../backend/services/hclArchParser'));
const { buildArchitectureModel } = require(path.join(__dirname, '../../../backend/services/architectureMapper'));
const { renderArchitectureSvg } = require(path.join(__dirname, '../../../backend/services/architectureSvg'));

const TWO_VPC_HCL = `
provider "aws" {
  region = "ap-south-1"
}

locals {
  vpc_names = ["mumbai-vpc-1", "mumbai-vpc-2"]
  public_names = ["public-a", "public-b", "public-c", "public-d"]
  private_names = ["private-a", "private-b", "private-c", "private-d"]
  azs = ["ap-south-1a", "ap-south-1b"]
}

resource "aws_vpc" "main" {
  count      = 2
  cidr_block = "10.\${count.index}.0.0/16"
  tags = { Name = local.vpc_names[count.index] }
}

resource "aws_subnet" "public" {
  count                   = 4
  vpc_id                  = aws_vpc.main[floor(count.index / 2)].id
  cidr_block              = "10.\${floor(count.index / 2)}.\${count.index % 2}.0/24"
  availability_zone       = local.azs[count.index % 2]
  map_public_ip_on_launch = true
  tags = { Name = local.public_names[count.index] }
}

resource "aws_subnet" "private" {
  count             = 4
  vpc_id            = aws_vpc.main[floor(count.index / 2)].id
  cidr_block        = "10.\${floor(count.index / 2)}.\${count.index % 2 + 10}.0/24"
  availability_zone = local.azs[count.index % 2]
  tags = { Name = local.private_names[count.index] }
}

resource "aws_internet_gateway" "main" {
  count  = 2
  vpc_id = aws_vpc.main[count.index].id
  tags = { Name = "igw-\${count.index}" }
}

resource "aws_eip" "nat" {
  count  = 2
  domain = "vpc"
}

resource "aws_nat_gateway" "main" {
  count         = 2
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index * 2].id
  tags = { Name = "nat-\${count.index}" }
}

resource "aws_route_table" "public" {
  count  = 2
  vpc_id = aws_vpc.main[count.index].id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main[count.index].id
  }
  tags = { Name = "public-rt-\${count.index}" }
}

resource "aws_route_table_association" "public" {
  count          = 4
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public[floor(count.index / 2)].id
}

resource "aws_route_table" "private" {
  count  = 2
  vpc_id = aws_vpc.main[count.index].id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.main[count.index].id
  }
  tags = { Name = "private-rt-\${count.index}" }
}

resource "aws_route_table_association" "private" {
  count          = 4
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private[floor(count.index / 2)].id
}

resource "aws_vpc_peering_connection" "main" {
  vpc_id      = aws_vpc.main[0].id
  peer_vpc_id = aws_vpc.main[1].id
  auto_accept = true
  tags = { Name = "mumbai-vpc-peering" }
}

resource "aws_vpc_endpoint" "s3" {
  count             = 2
  vpc_id            = aws_vpc.main[count.index].id
  service_name      = "com.amazonaws.ap-south-1.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.public[count.index].id, aws_route_table.private[count.index].id]
}

resource "aws_s3_bucket" "shared" {
  bucket = "mumbai-shared-bucket"
  tags = { Name = "Mumbai Shared S3" }
}

resource "aws_s3_bucket_policy" "vpc1" {
  bucket = aws_s3_bucket.shared.id
  policy = jsonencode({
    Statement = [{
      Action = ["s3:GetObject", "s3:PutObject"]
      Effect = "Allow"
      Resource = "*"
    }]
  })
}

resource "aws_s3_bucket_policy" "vpc2" {
  bucket = aws_s3_bucket.shared.id
  policy = jsonencode({
    Statement = [{
      Action = ["s3:GetObject", "s3:ListBucket"]
      Effect = "Allow"
      Resource = "*"
    }]
  })
}

resource "aws_s3_bucket_versioning" "shared" {
  bucket = aws_s3_bucket.shared.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "shared" {
  bucket = aws_s3_bucket.shared.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

resource "aws_s3_bucket_public_access_block" "shared" {
  bucket = aws_s3_bucket.shared.id
  block_public_acls = true
  block_public_policy = true
  ignore_public_acls = true
  restrict_public_buckets = true
}
`;

describe('AWS architecture diagram two-VPC regression', () => {
  test('resolves locals, maps networking resources, and creates peering/endpoint relationships', () => {
    const parsed = parseHclSources([{ filename: 'two-vpc.tf', content: TWO_VPC_HCL }]);
    const model = buildArchitectureModel(parsed);

    expect(model.regions).toHaveLength(1);
    expect(model.regions[0].name).toBe('ap-south-1');
    expect(model.regions[0].vpcs).toHaveLength(2);

    const allText = JSON.stringify(model);
    expect(allText).not.toContain('${local.');
    expect(allText).not.toContain('${count.');

    expect(model.uncategorized.filter(r => r.type === 'aws_vpc_peering_connection')).toEqual([]);
    expect(model.uncategorized.filter(r => r.type === 'aws_vpc_endpoint')).toEqual([]);
    expect(model.uncategorized.filter(r => r.type === 'aws_s3_bucket_policy')).toEqual([]);
    expect(model.uncategorized.filter(r => r.type === 'aws_s3_bucket_versioning')).toEqual([]);

    const peeringEdges = model.connections.filter(e => /VPC Peering/.test(e.label));
    expect(peeringEdges).toHaveLength(1);

    const endpointEdges = model.connections.filter(e => /S3 private access|S3 Gateway route association/.test(e.label));
    expect(endpointEdges.length).toBeGreaterThanOrEqual(2);

    const routeEdges = model.connections.filter(e => /0\.0\.0\.0\/0/.test(e.label));
    expect(routeEdges.length).toBeGreaterThanOrEqual(2);

    const natNodes = [];
    model.regions[0].vpcs.forEach(vpc => {
      vpc.availability_zones.forEach(az => {
        az.public_subnets.forEach(subnet => natNodes.push(...subnet.resources.filter(r => r.kind === 'nat')));
        az.private_subnets.forEach(subnet => {
          expect(subnet.resources.some(r => r.kind === 'nat')).toBe(false);
        });
      });
    });
    expect(natNodes).toHaveLength(2);

    const sharedS3 = model.regions[0].external_services.find(r => r.type === 'aws_s3_bucket');
    expect(sharedS3).toBeTruthy();
    expect(sharedS3.permissions).toEqual(expect.arrayContaining([
      expect.stringMatching(/Read\/Write|vpc1/i),
      expect.stringMatching(/Read-only|vpc2/i),
    ]));
    expect(sharedS3.permissions).toEqual(expect.arrayContaining(['Versioning', 'Encryption', 'Public access block']));
  });

  test('renders valid SVG with VPC-level peering and endpoint nodes', () => {
    const parsed = parseHclSources([{ filename: 'two-vpc.tf', content: TWO_VPC_HCL }]);
    const model = buildArchitectureModel(parsed);
    const { svg, width, height } = renderArchitectureSvg(model);

    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('VPC: mumbai-vpc-1');
    expect(svg).toContain('VPC: mumbai-vpc-2');
    expect(svg).toContain('S3 Gateway Endpoint');
    expect(svg).toContain('VPC Peering');
    expect(svg).toContain('Route Table');
    expect(svg).toContain('Mumbai Shared');
    expect(svg).toContain('S3 Bucket');
    expect(width).toBeGreaterThan(100);
    expect(height).toBeGreaterThan(100);
  });
});
