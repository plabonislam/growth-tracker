import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  EnrollmentStatus,
  MembershipStatus,
  TopicStatus,
  type ApproveEnrollment,
  type EnrollTopic,
} from 'shared';

import { EnrollmentsRepository, type Executor } from './enrollments.repository';

interface Caller {
  userId: string;
  isAuthority: boolean;
}

type Ineligibility =
  | 'topic_missing'
  | 'topic_closed'
  | 'not_active_member'
  | 'busy_elsewhere';

@Injectable()
export class EnrollmentsService {
  private readonly logger = new Logger(EnrollmentsService.name);

  constructor(private readonly repo: EnrollmentsRepository) {}

  /**
   * A learner's request to join a topic. They must not already be mid-request
   * or enrolled here, and must be eligible (see `findIneligibility`).
   */
  async applyToTopic(topicId: string, dto: EnrollTopic, caller: Caller) {
    this.logger.log(
      `applyToTopic() topicId=${topicId} userId=${caller.userId}`,
    );

    try {
      const existing = await this.repo.findEnrollment(topicId, caller.userId);
      if (existing) {
        throw new ConflictException(
          existing.status === EnrollmentStatus.pending
            ? 'You have already requested to enroll in this topic'
            : 'You have already enrolled in this topic',
        );
      }

      switch (await this.findIneligibility(topicId, caller.userId)) {
        case 'topic_missing':
          throw new NotFoundException('Topic not found');
        case 'topic_closed':
          throw new BadRequestException(
            'This topic is not open for enrollment yet',
          );
        case 'not_active_member':
          throw new BadRequestException(
            'Join this club before enrolling in its topics',
          );
        case 'busy_elsewhere':
          throw new BadRequestException(
            // Finishing is the only way out of this — there is no endpoint for
            // leaving a topic, so the message doesn't offer one.
            'Finish every module of your current topic before enrolling in another',
          );
      }

      const enrollment = await this.repo.insertEnrollment(
        topicId,
        caller.userId,
        dto.reason,
      );

      this.logger.log(`applyToTopic() succeeded id=${enrollment.id}`);
      return enrollment;
    } catch (error) {
      this.logger.error(
        `applyToTopic() failed for topicId=${topicId} userId=${caller.userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /** Where the caller stands with every topic they have ever requested. */
  findMyEnrollments(caller: Caller) {
    return this.repo.findEnrollmentsByUserId(caller.userId);
  }

  /**
   * A reviewer's decision on a request: the topic's mentor, its club's
   * coordinator, or an authority makes it, and only while it is still pending.
   *
   * Approving re-checks eligibility, since the learner's circumstances may
   * have changed since they applied: another approval may have landed, their
   * membership may have lapsed, or the topic may have closed. Rejecting never
   * needs to.
   */
  async decideTopicEnrollment(
    topicId: string,
    userId: string,
    dto: ApproveEnrollment,
    caller: Caller,
  ) {
    this.logger.log(
      `decideTopicEnrollment() topicId=${topicId} userId=${userId} action=${dto.action} caller=${caller.userId}`,
    );

    try {
      await this.assertMayDecide(topicId, caller);

      const updated =
        dto.action === 'approve'
          ? await this.approve(topicId, userId)
          : await this.settle(topicId, userId, EnrollmentStatus.rejected);
      const status = updated.status;

      this.logger.log(
        `decideTopicEnrollment() succeeded topicId=${topicId} userId=${userId} -> ${status}`,
      );

      // TODO: T5 — NotificationsService.create({ type: dto.action === 'approve'
      // ? 'enrollment_approved' : 'enrollment_rejected', userId, payload: { topicName } })
      return updated;
    } catch (error) {
      this.logger.error(
        `decideTopicEnrollment() failed for topicId=${topicId} userId=${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * The review queue as this caller is responsible for it: a mentor sees their
   * own topics, a coordinator every topic in their club, and an authority all
   * of them. Anyone else reviews nothing, and gets an empty queue rather than a
   * closed door — there is nothing of theirs being withheld.
   */
  async getPendingTopicEnrollments(
    limit: number = 10,
    offset: number = 0,
    caller: Caller,
  ) {
    const reviewerId = caller.isAuthority ? null : caller.userId;
    const [enrollments, total] = await Promise.all([
      this.repo.findPendingEnrollments(limit, offset, reviewerId),
      this.repo.countPendingEnrollments(reviewerId),
    ]);

    return {
      data: enrollments.map((enrollment) => ({
        id: enrollment.id,
        userId: enrollment.userId,
        topicId: enrollment.topicId,
        requester: {
          name: enrollment.userName,
          email: enrollment.userEmail,
        },
        target: enrollment.topicName,
        reason: enrollment.reason,
        status: enrollment.status,
        createdAt: enrollment.createdAt,
      })),
      total,
    };
  }

  /**
   * Runs under a per-learner lock, so two approvals for the same learner into
   * different topics are checked one after the other: the second sees the
   * first and is refused.
   */
  private approve(topicId: string, userId: string) {
    return this.repo.transaction(async (tx) => {
      await this.repo.lockLearnerForApproval(tx, userId);

      // A missing or settled request is reported as such before eligibility,
      // which would otherwise describe a request there is nothing left to do
      // about.
      const existing = await this.repo.findEnrollment(topicId, userId, tx);
      if (!existing) throw new NotFoundException('Enrollment not found');
      if (existing.status !== EnrollmentStatus.pending) {
        throw new ConflictException('This request has already been decided');
      }

      switch (await this.findIneligibility(topicId, userId, tx)) {
        case 'topic_missing':
        case 'topic_closed':
          throw new BadRequestException(
            'This topic is no longer open for enrollment',
          );
        case 'not_active_member':
          throw new BadRequestException(
            'This learner is no longer an active member of the topic’s club',
          );
        case 'busy_elsewhere':
          throw new BadRequestException(
            'This learner is already working through another topic',
          );
      }

      return this.settle(topicId, userId, EnrollmentStatus.approved, tx);
    });
  }

  private async settle(
    topicId: string,
    userId: string,
    status: EnrollmentStatus,
    tx?: Executor,
  ) {
    const updated = await this.repo.decidePendingEnrollment(
      topicId,
      userId,
      status,
      tx,
    );
    if (updated) return updated;

    // Nothing was pending. Either the request never existed, or another
    // reviewer settled it between this call and the update.
    const existing = await this.repo.findEnrollment(topicId, userId, tx);
    if (!existing) throw new NotFoundException('Enrollment not found');
    throw new ConflictException('This request has already been decided');
  }

  /**
   * Why this learner may not hold an approved enrollment in this topic, or
   * `null` if they may. Applying and approving both ask, so a request that was
   * fine when made is refused if things have changed by the time it is
   * decided. The learner may not if:
   *
   * - the topic is gone, archived, or not published;
   * - their membership in its club is anything but `active`;
   * - they are part-way through another topic. One they have finished every
   *   module of, or one in a club they are on break from, doesn't count (see
   *   `findBlockingEnrollmentElsewhere`).
   */
  private async findIneligibility(
    topicId: string,
    userId: string,
    tx?: Executor,
  ): Promise<Ineligibility | null> {
    const topic = await this.repo.findTopicById(topicId, tx);
    if (!topic || topic.archived) return 'topic_missing';
    if (topic.status !== TopicStatus.published) return 'topic_closed';

    const membership = await this.repo.findClubMembership(
      topic.clubId,
      userId,
      tx,
    );
    if (membership?.status !== MembershipStatus.active) {
      return 'not_active_member';
    }

    const elsewhere = await this.repo.findBlockingEnrollmentElsewhere(
      topicId,
      userId,
      tx,
    );
    if (elsewhere) return 'busy_elsewhere';

    return null;
  }

  /**
   * Deciding is the mentor's call first — they author the curriculum and take
   * the learner on — and the coordinator's, who answers for the club the topic
   * sits in and already decides its memberships. An authority stands in for
   * either.
   */
  private async assertMayDecide(topicId: string, caller: Caller) {
    if (caller.isAuthority) return;

    if (await this.repo.findTopicMentor(topicId, caller.userId)) return;

    const topic = await this.repo.findTopicById(topicId);
    if (
      topic &&
      (await this.repo.findClubCoordinatorMatch(topic.clubId, caller.userId))
    ) {
      return;
    }

    throw new ForbiddenException(
      'Only this topic’s mentor or its club coordinator can decide enrollment requests',
    );
  }
}
