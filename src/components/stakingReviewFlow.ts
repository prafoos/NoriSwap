export function stakingReviewAcknowledged<T extends object>(review: T, confirmed?: T): boolean {
  return review === confirmed;
}
