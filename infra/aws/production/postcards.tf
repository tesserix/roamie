resource "aws_s3_bucket" "cards" {
  bucket = "roamie-production-postcards-838547582458"
  lifecycle { prevent_destroy = true }
}
resource "aws_s3_bucket_public_access_block" "cards" {
  bucket                  = aws_s3_bucket.cards.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
resource "aws_s3_bucket_server_side_encryption_configuration" "cards" {
  bucket = aws_s3_bucket.cards.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}
resource "aws_s3_bucket_lifecycle_configuration" "cards" {
  bucket = aws_s3_bucket.cards.id
  rule {
    id     = "expire-postcards"
    status = "Enabled"
    filter { prefix = "postcards/" }
    expiration { days = 30 }
  }
}
resource "aws_s3_bucket_policy" "cards" {
  bucket = aws_s3_bucket.cards.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny", Principal = "*", Action = "s3:*"
      Resource  = [aws_s3_bucket.cards.arn, "${aws_s3_bucket.cards.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}
