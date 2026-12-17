import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { CourseModulesController } from '../course-modules.controller';
import { CourseModulesService } from '../course-modules.service';

// These tests send real HTTP requests so that Nest/Express route matching is
// exercised. Calling controller methods directly (as the controller spec does)
// skips routing entirely and cannot catch one route shadowing another.

const mockService = {
  findByTopic: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  delete: jest.fn(),
  reorder: jest.fn(),
  addResource: jest.fn(),
  removeResource: jest.fn(),
};

describe('CourseModulesController routing', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [CourseModulesController],
      providers: [{ provide: CourseModulesService, useValue: mockService }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('PATCH /topics/:topicId/modules/reorder reaches reorder, not update', async () => {
    mockService.reorder.mockResolvedValue(undefined);
    const body = { moduleIds: ['mod-a', 'mod-b'] };

    await request(app.getHttpServer())
      .patch('/topics/topic-1/modules/reorder')
      .send(body)
      .expect(200);

    expect(mockService.reorder).toHaveBeenCalledTimes(1);
    expect(mockService.reorder).toHaveBeenCalledWith(
      'topic-1',
      body,
      undefined,
    );
    expect(mockService.update).not.toHaveBeenCalled();
  });

  it('PATCH /topics/:topicId/modules/:id with a UUID reaches update', async () => {
    const id = '3f1c2b9e-8a4d-4c6b-9f2e-1a2b3c4d5e6f';
    mockService.update.mockResolvedValue({ id });

    await request(app.getHttpServer())
      .patch(`/topics/topic-1/modules/${id}`)
      .send({ title: 'Renamed' })
      .expect(200);

    expect(mockService.update).toHaveBeenCalledWith(
      id,
      { title: 'Renamed' },
      undefined,
    );
    expect(mockService.reorder).not.toHaveBeenCalled();
  });

  it('PATCH /topics/:topicId/modules/:id with a non-UUID id returns 400', async () => {
    await request(app.getHttpServer())
      .patch('/topics/topic-1/modules/not-a-uuid')
      .send({ title: 'Renamed' })
      .expect(400);

    expect(mockService.update).not.toHaveBeenCalled();
  });
});
